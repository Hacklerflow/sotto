import { eq, sql, type SQL } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { responses, resultSnapshots, surveys, usedSignatures } from '../../../drizzle/answer-schema';
import { countViews, type ChartType, type Question, type SurveyConfig } from '../types/survey';
import { buildLabeler, labelsForQuestion, type Answers } from './binning';
import { sampleDiscreteLaplace } from './differential-privacy';
import {
	crossTabSensitivity,
	distributionSensitivity,
	noiseRateDenominator,
	noiseRateNumerator,
	plusMinusFor
} from '../noise-budget';
import { discardPool, freshPooledAnswers } from './mix-pool';
import { loadSurveyForAggregation, MINIMUM_RESPONSES } from './threshold';

export type AggregatedPoint = {
	x: string;
	y: string;
	count: number;
	size?: number;
};
export type AggregatedFlow = { source: string; target: string; count: number };

export type AggregatedDimension = {
	index: number;
	chartType: ChartType;
	xAxis: string;
	yAxis: string;
	sizeAxis?: string;
	points: AggregatedPoint[];
	flows?: AggregatedFlow[];
	plusMinus: number;
};

export type CategoryDistribution = {
	questionId: string;
	questionText: string;
	entries: { label: string; count: number }[];
	plusMinus: number;
};

export type AggregatedData = {
	responseCount: number;
	epsilon: number;
	dimensions: AggregatedDimension[];
	categories: CategoryDistribution[];
};

export type ResultSnapshot = {
	id: string;
	surveyId: string;
	frozenAt: string;
	aggregatedData: AggregatedData;
};

type NoiseBudget = { epsilon: number; viewCount: number };

function noiseBudget(config: SurveyConfig): NoiseBudget {
	return { epsilon: config.epsilon, viewCount: countViews(config) };
}

function addNoise(budget: NoiseBudget, sensitivity: number, value: number): number {
	return (
		value +
		sampleDiscreteLaplace(
			noiseRateNumerator(budget.epsilon),
			noiseRateDenominator(budget.viewCount, sensitivity)
		)
	);
}

function viewPlusMinus(budget: NoiseBudget, sensitivity: number): number {
	return plusMinusFor(budget.epsilon, budget.viewCount, sensitivity);
}

function findQuestion(config: SurveyConfig, id: string): Question {
	const question = config.questions.find((candidate) => candidate.id === id);
	if (!question) throw new Error(`unknown question id: ${id}`);
	return question;
}

// Deduplicated so a repeated option can never count one person twice beyond the sensitivity.
function labelsOf(labeler: (answers: Answers) => string[] | null, response: Answers): string[] | null {
	const labels = labeler(response);
	return labels ? [...new Set(labels)] : null;
}

// Offset above the range minimum, clamped and rounded so one person moves a sum by at most max − min.
// Null for a missing value: counting such a respondent would pull the mean toward the minimum.
function sizeOffset(question: Question, response: Answers): number | null {
	const { min, max } = question.range ?? { min: 0, max: 0 };
	const value = response[question.id];
	if (typeof value !== 'number' || !Number.isFinite(value)) return null;
	return Math.round(Math.min(max, Math.max(min, value))) - min;
}

// Validation rejects repeated labels; deduplicating here as well guarantees no label is ever
// published twice, which would spend the budget of one view twice.
function distinctLabels(question: Question): string[] {
	return [...new Set(labelsForQuestion(question))];
}

type GridCell = { x: string; y: string; count: number; offsetSum: number };

function cellKey(x: string, y: string): string {
	return JSON.stringify([x, y]);
}

// The full grid of fixed labels, so empty cells exist and get noise like every other cell.
function tallyGrid(
	xQuestion: Question,
	yQuestion: Question,
	sizeQuestion: Question | undefined,
	answers: Answers[]
): GridCell[] {
	const grid = new Map<string, GridCell>();
	for (const x of distinctLabels(xQuestion)) {
		for (const y of distinctLabels(yQuestion)) {
			grid.set(cellKey(x, y), { x, y, count: 0, offsetSum: 0 });
		}
	}
	const xLabeler = buildLabeler(xQuestion);
	const yLabeler = buildLabeler(yQuestion);
	for (const response of answers) {
		const xLabels = labelsOf(xLabeler, response);
		const yLabels = labelsOf(yLabeler, response);
		if (!xLabels || !yLabels) continue;
		const offset = sizeQuestion ? sizeOffset(sizeQuestion, response) : 0;
		if (offset === null) continue;
		for (const x of xLabels) {
			for (const y of yLabels) {
				const cell = grid.get(cellKey(x, y));
				if (!cell) continue;
				cell.count += 1;
				cell.offsetSum += offset;
			}
		}
	}
	return [...grid.values()];
}

// Noisy sum divided by the cell's noisy count; the division and the clamping to the range are
// post-processing and cost no budget.
function noisyMean(
	budget: NoiseBudget,
	sizeQuestion: Question,
	sumSensitivity: number,
	cell: GridCell,
	noisyCount: number
): number {
	const { min, max } = sizeQuestion.range ?? { min: 0, max: 0 };
	const noisySum = addNoise(budget, sumSensitivity, cell.offsetSum);
	const mean = Math.round(min + Math.max(0, noisySum) / Math.max(1, noisyCount));
	return Math.min(max, mean);
}

function aggregateDimension(
	config: SurveyConfig,
	budget: NoiseBudget,
	answers: Answers[],
	index: number
): AggregatedDimension {
	const dimension = config.dimensions[index];
	const xQuestion = findQuestion(config, dimension.xAxis);
	const yQuestion = findQuestion(config, dimension.yAxis);
	const sizeQuestion = dimension.sizeAxis ? findQuestion(config, dimension.sizeAxis) : undefined;
	const countSensitivity = crossTabSensitivity(xQuestion, yQuestion);
	const sizeRange = sizeQuestion?.range ? sizeQuestion.range.max - sizeQuestion.range.min : 0;
	const sumSensitivity = sizeRange * countSensitivity;

	const points: AggregatedPoint[] = [];
	// With a size axis the counts cover only people who answered x, y and the size question.
	for (const cell of tallyGrid(xQuestion, yQuestion, sizeQuestion, answers)) {
		const count = Math.max(0, addNoise(budget, countSensitivity, cell.count));
		if (count === 0) continue;
		const point: AggregatedPoint = { x: cell.x, y: cell.y, count };
		if (sizeQuestion) point.size = noisyMean(budget, sizeQuestion, sumSensitivity, cell, count);
		points.push(point);
	}

	const result: AggregatedDimension = {
		index,
		chartType: dimension.chartType,
		xAxis: dimension.xAxis,
		yAxis: dimension.yAxis,
		points,
		plusMinus: viewPlusMinus(budget, countSensitivity)
	};
	if (dimension.sizeAxis) result.sizeAxis = dimension.sizeAxis;
	if (dimension.chartType === 'sankey') {
		result.flows = points.map((point) => ({
			source: point.x,
			target: point.y,
			count: point.count
		}));
	}
	return result;
}

// Every label of the question is published in fixed order, zero or not, so the shape of the
// output reveals nothing about which options were chosen.
function aggregateDistribution(
	question: Question,
	budget: NoiseBudget,
	answers: Answers[]
): CategoryDistribution {
	const labels = distinctLabels(question);
	const counts = new Map(labels.map((label) => [label, 0]));
	const labeler = buildLabeler(question);
	for (const response of answers) {
		for (const label of labelsOf(labeler, response) ?? []) {
			const current = counts.get(label);
			if (current !== undefined) counts.set(label, current + 1);
		}
	}
	const sensitivity = distributionSensitivity(question);
	return {
		questionId: question.id,
		questionText: question.text,
		entries: labels.map((label) => ({
			label,
			count: Math.max(0, addNoise(budget, sensitivity, counts.get(label) ?? 0))
		})),
		plusMinus: viewPlusMinus(budget, sensitivity)
	};
}

// Exported for tests that check the output shape without a database.
export function aggregate(config: SurveyConfig, answers: Answers[]): AggregatedData {
	const budget = noiseBudget(config);
	return {
		responseCount: answers.length,
		epsilon: config.epsilon,
		dimensions: config.dimensions.map((_, index) =>
			aggregateDimension(config, budget, answers, index)
		),
		categories: config.distributions.map((questionId) =>
			aggregateDistribution(findQuestion(config, questionId), budget, answers)
		)
	};
}

export class AlreadyFrozenError extends Error {
	constructor() {
		super('survey already frozen');
	}
}

// Deleted rows stay in table pages and the WAL until vacuumed and checkpointed.
const RECLAIM_STEPS: { name: string; statement: SQL }[] = [
	{ name: 'VACUUM responses', statement: sql`VACUUM responses` },
	{ name: 'VACUUM used_signatures', statement: sql`VACUUM used_signatures` },
	{ name: 'CHECKPOINT', statement: sql`CHECKPOINT` }
];

function errorCode(error: unknown): string {
	if (typeof error === 'object' && error !== null && 'code' in error) {
		return typeof error.code === 'string' ? ` (${error.code})` : '';
	}
	return '';
}

// Runs outside any transaction (VACUUM cannot run inside one), after a freeze and after deleting a
// survey. A failure leaves the committed change valid; the log line names only the occasion, the
// step and the SQL state, never answer data.
export async function reclaimDeletedAnswers(
	surveyId: string,
	occasion: 'freeze' | 'delete'
): Promise<void> {
	for (const step of RECLAIM_STEPS) {
		try {
			await answerDb.execute(step.statement);
		} catch (error) {
			console.error(`${occasion} cleanup for survey ${surveyId}: ${step.name} failed${errorCode(error)}`);
		}
	}
}

// One snapshot per survey, and freezing closes the survey, so two snapshots at n and n+1
// responses can never be diffed to recover a single answer. The status update runs first and
// takes the survey row lock, serializing concurrent freezes and threshold flushes; any throw
// rolls everything back and leaves the pool untouched. The pooled remainder is counted in memory
// and never written. Noise is drawn here once and stored; raw answers and used signatures go in
// the same transaction.
export async function freezeResults(surveyId: string): Promise<ResultSnapshot> {
	const snapshot = await answerDb.transaction(async (transaction) => {
		const closed = await transaction
			.update(surveys)
			.set({ status: 'closed' })
			.where(eq(surveys.id, surveyId))
			.returning({ id: surveys.id });
		if (closed.length === 0) throw new Error('survey not found');
		const existing = await transaction
			.select({ id: resultSnapshots.id })
			.from(resultSnapshots)
			.where(eq(resultSnapshots.surveyId, surveyId));
		if (existing.length > 0) throw new AlreadyFrozenError();
		const { config, answers: storedAnswers } = await loadSurveyForAggregation(surveyId, transaction);
		const pooledAnswers = (await freshPooledAnswers(transaction, surveyId)) as Answers[];
		const answers = [...storedAnswers, ...pooledAnswers];
		if (answers.length < MINIMUM_RESPONSES) throw new Error('anonymity threshold not met');
		const aggregatedData = aggregate(config, answers);
		const [row] = await transaction
			.insert(resultSnapshots)
			.values({ surveyId, data: aggregatedData })
			.returning();
		await transaction.update(surveys).set({ thresholdMet: true }).where(eq(surveys.id, surveyId));
		await transaction.delete(responses).where(eq(responses.surveyId, surveyId));
		await transaction.delete(usedSignatures).where(eq(usedSignatures.surveyId, surveyId));
		return {
			id: row.id,
			surveyId,
			frozenAt: row.frozenAt.toISOString(),
			aggregatedData
		};
	});
	discardPool(surveyId);
	await reclaimDeletedAnswers(surveyId, 'freeze');
	return snapshot;
}
