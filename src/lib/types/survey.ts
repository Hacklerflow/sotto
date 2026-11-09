import { formatNumber } from '../number-format';
import {
	crossTabSensitivity,
	distributionSensitivity,
	MINIMUM_PLUS_MINUS,
	plusMinusFor
} from '../noise-budget';

// No free-text question type on purpose: free text can identify respondents.
export const QUESTION_TYPES = ['number', 'single-choice', 'multi-choice', 'range'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const CHART_TYPES = ['sankey', 'scatter', 'bubble', 'bar'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export type Question = {
	id: string;
	text: string;
	type: QuestionType;
	options?: string[];
	unit?: string;
	range?: { min: number; max: number };
	bins?: number[];
};

export type Dimension = {
	xAxis: string;
	yAxis: string;
	sizeAxis?: string;
	chartType: ChartType;
};

export type Visualization = {
	dimensionIndex: number;
	title?: string;
};

export type SurveyConfig = {
	questions: Question[];
	dimensions: Dimension[];
	visualizations: Visualization[];
	distributions: string[];
	epsilon: number;
};

export const EPSILON_MINIMUM = 2;
export const EPSILON_MAXIMUM = 8;
export const EPSILON_DEFAULT = 6;
export const MAXIMUM_VIEWS = 5;
export const MAXIMUM_MULTI_CHOICE_OPTIONS = 4;
export const MAXIMUM_RANGE_SPAN = 1_000_000;
export const RANGE_CLASS_COUNT = 4;

// A range without bins is split into equal classes; shared by the labels and the label collision check.
export function rangeClassEdges(range: { min: number; max: number }): number[] {
	return Array.from(
		{ length: RANGE_CLASS_COUNT + 1 },
		(_, index) => range.min + ((range.max - range.min) * index) / RANGE_CLASS_COUNT
	);
}

// Edges like 1000 and 1040 both print as "1k"; the classes would be indistinguishable and their
// label would be published twice.
function hasDistinctEdgeLabels(edges: number[]): boolean {
	return new Set(edges.map(formatNumber)).size === edges.length;
}

// A size axis is an extra published view, so it counts like a distribution.
export function countViews(config: Pick<SurveyConfig, 'dimensions' | 'distributions'>): number {
	const sizeAxes = config.dimensions.filter((dimension) => dimension.sizeAxis !== undefined).length;
	return config.distributions.length + config.dimensions.length + sizeAxes;
}

export type Survey = {
	id: string;
	title: string;
	config: SurveyConfig;
	status: string;
	thresholdMet: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateQuestion(raw: unknown, seenIds: Set<string>): Question {
	if (!isRecord(raw)) throw new Error('question must be an object');
	if (typeof raw.id !== 'string' || raw.id === '') throw new Error('question id required');
	if (seenIds.has(raw.id)) throw new Error(`duplicate question id: ${raw.id}`);
	seenIds.add(raw.id);
	if (typeof raw.type !== 'string') throw new Error('question type required');
	if (!(QUESTION_TYPES as readonly string[]).includes(raw.type)) {
		throw new Error(`invalid question type: ${raw.type}`);
	}
	const type = raw.type as QuestionType;
	if (typeof raw.text !== 'string' || raw.text.trim() === '') throw new Error('question text required');
	const question: Question = { id: raw.id, text: raw.text, type };
	if (type === 'single-choice' || type === 'multi-choice') {
		const options = raw.options;
		if (
			!Array.isArray(options) ||
			options.length < 2 ||
			!options.every((option) => typeof option === 'string' && option.trim() !== '')
		) {
			throw new Error('choice questions need at least two options');
		}
		if (type === 'multi-choice' && options.length > MAXIMUM_MULTI_CHOICE_OPTIONS) {
			throw new Error(`multi-choice questions allow at most ${MAXIMUM_MULTI_CHOICE_OPTIONS} options`);
		}
		// A repeated option would be published as two cells that one answer fills both of.
		if (new Set(options).size !== options.length) throw new Error('options must be unique');
		question.options = options.map(String);
	}
	if (type === 'number' && raw.unit !== undefined) {
		if (typeof raw.unit !== 'string') throw new Error('unit must be a string');
		question.unit = raw.unit;
	}
	if (type === 'number') {
		const bins = raw.bins;
		if (
			!Array.isArray(bins) ||
			bins.length < 2 ||
			!bins.every((bound) => typeof bound === 'number' && Number.isFinite(bound)) ||
			!bins.every((bound, index) => index === 0 || bound > bins[index - 1])
		) {
			throw new Error('number question needs at least two ascending bins');
		}
		if (!hasDistinctEdgeLabels(bins)) throw new Error('bin edges must produce distinct labels');
		question.bins = [...bins];
	}
	if (type === 'range') {
		const range = raw.range;
		if (
			!isRecord(range) ||
			typeof range.min !== 'number' ||
			typeof range.max !== 'number' ||
			!(range.min < range.max)
		) {
			throw new Error('range questions need min < max');
		}
		// Keeps the noise sampler's argument below its 2^32 limit.
		if (range.max - range.min > MAXIMUM_RANGE_SPAN) throw new Error(`range must span at most ${MAXIMUM_RANGE_SPAN}`);
		question.range = { min: range.min, max: range.max };
		if (!hasDistinctEdgeLabels(rangeClassEdges(question.range))) {
			throw new Error('bin edges must produce distinct labels');
		}
	}
	return question;
}

export function validateAnswers(
	answers: Record<string, unknown>,
	config: SurveyConfig
): Record<string, unknown> {
	const validated: Record<string, unknown> = {};
	for (const question of config.questions) {
		const value = answers[question.id];
		if (value === undefined || value === null) continue;
		switch (question.type) {
			case 'number':
				if (typeof value !== 'number' || !Number.isFinite(value)) {
					throw new Error(`answer for ${question.id} must be a finite number`);
				}
				validated[question.id] = value;
				break;
			case 'range':
				if (typeof value !== 'number' || !Number.isFinite(value)) {
					throw new Error(`answer for ${question.id} must be a finite number`);
				}
				if (question.range && (value < question.range.min || value > question.range.max)) {
					throw new Error(`answer for ${question.id} out of range`);
				}
				validated[question.id] = value;
				break;
			case 'single-choice':
				if (typeof value !== 'string' || !question.options?.includes(value)) {
					throw new Error(`answer for ${question.id} must be one of the options`);
				}
				validated[question.id] = value;
				break;
			case 'multi-choice':
				if (
					!Array.isArray(value) ||
					!value.every((item) => typeof item === 'string' && question.options?.includes(item))
				) {
					throw new Error(`answer for ${question.id} must be an array of valid options`);
				}
				// Deduplicated: ["A","A"] would count one person twice and fake a group of k.
				validated[question.id] = [...new Set(value)];
				break;
		}
	}
	return validated;
}

function questionById(questions: Question[], id: string): Question {
	const question = questions.find((candidate) => candidate.id === id);
	if (!question) throw new Error(`unknown question id: ${id}`);
	return question;
}

// Creation policy, not structure: the floor of ± 2 per view is enforced when a survey is created
// (API and builder), never when a stored survey is loaded, so a later change of the floor cannot
// break existing or frozen surveys. A size view is gated by its dimension's count interval.
export function assertCreationPolicy(config: SurveyConfig): void {
	assertMinimumNoise(config, countViews(config));
}

function assertMinimumNoise(
	config: Pick<SurveyConfig, 'questions' | 'dimensions' | 'distributions' | 'epsilon'>,
	viewCount: number
): void {
	const sensitivities = [
		...config.distributions.map((id) => distributionSensitivity(questionById(config.questions, id))),
		...config.dimensions.map((dimension) =>
			crossTabSensitivity(
				questionById(config.questions, dimension.xAxis),
				questionById(config.questions, dimension.yAxis)
			)
		)
	];
	const tooLittleNoise = sensitivities.some(
		(sensitivity) => plusMinusFor(config.epsilon, viewCount, sensitivity) < MINIMUM_PLUS_MINUS
	);
	if (tooLittleNoise) throw new Error('noise too small: choose a smaller epsilon or more views');
}

export function validateSurveyConfig(config: unknown): SurveyConfig {
	if (!isRecord(config)) throw new Error('config must be an object');
	const rawQuestions = config.questions ?? [];
	if (!Array.isArray(rawQuestions)) throw new Error('questions must be an array');
	const ids = new Set<string>();
	const questions = rawQuestions.map((question) => validateQuestion(question, ids));

	const rawDimensions = config.dimensions ?? [];
	if (!Array.isArray(rawDimensions)) throw new Error('dimensions must be an array');
	const dimensions: Dimension[] = rawDimensions.map((dimension) => {
		if (!isRecord(dimension)) throw new Error('dimension must be an object');
		if (!(CHART_TYPES as readonly string[]).includes(dimension.chartType as string)) {
			throw new Error(`invalid chart type: ${String(dimension.chartType)}`);
		}
		const references = [dimension.xAxis, dimension.yAxis];
		if (dimension.sizeAxis !== undefined) references.push(dimension.sizeAxis);
		for (const reference of references) {
			if (typeof reference !== 'string' || !ids.has(reference)) {
				throw new Error(`unknown question id: ${String(reference)}`);
			}
		}
		if (dimension.sizeAxis !== undefined) {
			const sizeQuestion = questions.find((question) => question.id === dimension.sizeAxis);
			if (
				sizeQuestion?.type !== 'range' ||
				!sizeQuestion.range ||
				!Number.isInteger(sizeQuestion.range.min) ||
				!Number.isInteger(sizeQuestion.range.max)
			) {
				throw new Error('size axis must be a range question with integer bounds');
			}
		}
		const normalized: Dimension = {
			xAxis: dimension.xAxis as string,
			yAxis: dimension.yAxis as string,
			chartType: dimension.chartType as ChartType
		};
		if (dimension.sizeAxis !== undefined) normalized.sizeAxis = dimension.sizeAxis as string;
		return normalized;
	});

	const rawVisualizations = config.visualizations ?? [];
	if (!Array.isArray(rawVisualizations)) throw new Error('visualizations must be an array');
	const visualizations: Visualization[] = rawVisualizations.map((visualization) => {
		if (
			!isRecord(visualization) ||
			typeof visualization.dimensionIndex !== 'number' ||
			!Number.isInteger(visualization.dimensionIndex) ||
			visualization.dimensionIndex < 0 ||
			visualization.dimensionIndex >= dimensions.length
		) {
			throw new Error('visualization must reference an existing dimension');
		}
		const normalized: Visualization = { dimensionIndex: visualization.dimensionIndex };
		if (typeof visualization.title === 'string') normalized.title = visualization.title;
		return normalized;
	});

	const rawDistributions = config.distributions ?? [];
	if (!Array.isArray(rawDistributions)) throw new Error('distributions must be an array');
	const distributions = rawDistributions.map((reference) => {
		if (typeof reference !== 'string' || !ids.has(reference)) {
			throw new Error(`unknown question id: ${String(reference)}`);
		}
		return reference;
	});
	// A repeated distribution would publish the same view twice and spend its budget twice.
	if (new Set(distributions).size !== distributions.length) {
		throw new Error('distributions must not repeat a question');
	}

	const epsilon = config.epsilon ?? EPSILON_DEFAULT;
	if (
		typeof epsilon !== 'number' ||
		!Number.isFinite(epsilon) ||
		epsilon < EPSILON_MINIMUM ||
		epsilon > EPSILON_MAXIMUM ||
		!Number.isInteger(epsilon * 2)
	) {
		throw new Error('epsilon must be between 2 and 8 in steps of 0.5');
	}

	const viewCount = countViews({ dimensions, distributions });
	if (viewCount < 1) throw new Error('at least one view required');
	if (viewCount > MAXIMUM_VIEWS) throw new Error(`at most ${MAXIMUM_VIEWS} views per survey`);

	return { questions, dimensions, visualizations, distributions, epsilon };
}
