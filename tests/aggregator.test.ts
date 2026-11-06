import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign, getSurveyPublicKey } from '../src/lib/server/blind-signer';
import { createInvitations, createSurvey, redeemInvitation } from '../src/lib/server/invitations';
import { acceptSubmission, clearPoolForTests } from '../src/lib/server/mix-pool';
import { aggregate, freezeResults } from '../src/lib/server/aggregator';
import { labelsForQuestion } from '../src/lib/server/binning';
import { noiseInterval90, viewSensitivity } from '../src/lib/noise-budget';
import { loadSurveyResults } from '../src/lib/server/results';
import { responses, resultSnapshots, surveys, usedSignatures } from '../drizzle/answer-schema';
import type { SurveyConfig } from '../src/lib/types/survey';
import { config, createTestSurvey, insertAnswers, plainAnswers } from './aggregation-fixtures';

const suite = RSABSSA.SHA384.PSS.Deterministic();

let surveyId: string;

beforeEach(async () => {
	clearPoolForTests();
	surveyId = await createTestSurvey();
});

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

async function obtainCredential(targetSurveyId: string) {
	const [invitation] = await createInvitations(targetSurveyId, [
		{ email: `aggregator-${crypto.randomUUID()}@test.com`, name: 'Aggregator' }
	]);
	return signFor(targetSurveyId, invitation.token);
}

// All invitations first: the first signature locks the invitee list.
async function obtainCredentials(targetSurveyId: string, count: number) {
	const invitations = await createInvitations(
		targetSurveyId,
		Array.from({ length: count }, (_, index) => ({
			email: `aggregator-${crypto.randomUUID()}@test.com`,
			name: `Aggregator ${index}`
		}))
	);
	const credentials = [];
	for (const invitation of invitations) credentials.push(await signFor(targetSurveyId, invitation.token));
	return credentials;
}

async function signFor(targetSurveyId: string, token: string) {
	const { userId } = await redeemInvitation(token);
	const publicKey = await crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from((await getSurveyPublicKey(targetSurveyId)) as string, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const message = crypto.getRandomValues(new Uint8Array(32));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);
	const blindSignature = await blindSign(blindedMsg, targetSurveyId, userId);
	return { signature: await suite.finalize(publicKey, message, blindSignature, inv), message };
}

async function rowCount(table: typeof responses | typeof usedSignatures, targetSurveyId: string) {
	return (await answerDb.select().from(table).where(eq(table.surveyId, targetSurveyId))).length;
}

test('freezeResults refuses when threshold is not met', async () => {
	await insertAnswers(surveyId, plainAnswers(5));
	await expect(freezeResults(surveyId)).rejects.toThrow('threshold');
});

test('freezeResults persists the snapshot', async () => {
	await insertAnswers(surveyId, plainAnswers(20));
	const snapshot = await freezeResults(surveyId);
	const [row] = await answerDb
		.select()
		.from(resultSnapshots)
		.where(eq(resultSnapshots.id, snapshot.id));
	expect(row.surveyId).toBe(surveyId);
	expect(Date.parse(snapshot.frozenAt)).not.toBeNaN();
});

test('freeze includes pooled answers', async () => {
	const survey = await createSurvey('Pooled', config);
	await insertAnswers(survey.id, plainAnswers(9));
	const credential = await obtainCredential(survey.id);
	const state = await acceptSubmission(survey.id, credential.signature, credential.message, {
		age: 30,
		income: 40000,
		channel: 'Online'
	});
	expect(state).toBe('pooled');
	const snapshot = await freezeResults(survey.id);
	expect(snapshot.aggregatedData.responseCount).toBe(10);
});

// Records every table the freeze inserts into, inside its own transaction.
function recordInsertedTables(tables: unknown[]) {
	const originalTransaction = answerDb.transaction.bind(answerDb);
	return vi.spyOn(answerDb, 'transaction').mockImplementation(((
		callback: (transaction: unknown) => Promise<unknown>
	) =>
		originalTransaction((transaction) => {
			const originalInsert = transaction.insert.bind(transaction);
			vi.spyOn(transaction, 'insert').mockImplementation(((table: unknown) => {
				tables.push(table);
				return originalInsert(table as typeof responses);
			}) as never);
			return callback(transaction);
		})) as never);
}

test('freeze counts the pooled remainder without ever writing it as rows', async () => {
	const survey = await createSurvey('Remainder', config);
	await insertAnswers(survey.id, plainAnswers(9));
	for (const credential of await obtainCredentials(survey.id, 2)) {
		const state = await acceptSubmission(survey.id, credential.signature, credential.message, {
			channel: 'Online'
		});
		expect(state).toBe('pooled');
	}
	const insertedTables: unknown[] = [];
	const spy = recordInsertedTables(insertedTables);
	try {
		const snapshot = await freezeResults(survey.id);
		expect(snapshot.aggregatedData.responseCount).toBe(11);
	} finally {
		spy.mockRestore();
	}
	expect(insertedTables).toContain(resultSnapshots);
	expect(insertedTables).not.toContain(responses);
	expect(insertedTables).not.toContain(usedSignatures);
	expect(await rowCount(responses, survey.id)).toBe(0);
});

test('freeze deletes raw answers and used signatures', async () => {
	const survey = await createSurvey('Deleted', config);
	await insertAnswers(survey.id, plainAnswers(12));
	const credential = await obtainCredential(survey.id);
	await acceptSubmission(survey.id, credential.signature, credential.message, { channel: 'Online' });
	expect(await rowCount(responses, survey.id)).toBe(12);
	await freezeResults(survey.id);
	expect(await rowCount(responses, survey.id)).toBe(0);
	expect(await rowCount(usedSignatures, survey.id)).toBe(0);
});

test('a refused freeze keeps raw answers and leaves the survey waiting', async () => {
	await insertAnswers(surveyId, plainAnswers(9));
	await expect(freezeResults(surveyId)).rejects.toThrow('anonymity threshold not met');
	expect(await rowCount(responses, surveyId)).toBe(9);
	expect((await loadSurveyResults(surveyId)).state).toBe('waiting');
});

test('a failed cleanup after commit keeps the freeze and logs no content', async () => {
	await insertAnswers(surveyId, plainAnswers(12));
	const execute = vi
		.spyOn(answerDb, 'execute')
		.mockRejectedValue(Object.assign(new Error('Gallery 30000'), { code: '42501' }));
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		const snapshot = await freezeResults(surveyId);
		expect(snapshot.aggregatedData.responseCount).toBe(12);
		expect(execute).toHaveBeenCalledTimes(3);
		const logged = log.mock.calls.flat().map(String).join('\n');
		expect(logged).toContain('42501');
		expect(logged).not.toContain('Gallery');
		expect(logged).not.toContain('30000');
	} finally {
		execute.mockRestore();
		log.mockRestore();
	}
	expect((await loadSurveyResults(surveyId)).state).toBe('ready');
});

test('every grid cell is noised, shown counts are non-negative integers', async () => {
	const ageLabels = labelsForQuestion(config.questions[0]);
	const incomeLabels = labelsForQuestion(config.questions[1]);
	// plainAnswers fill only the five diagonal cells of the 5 x 5 age/income grid.
	const answeredCells = new Set(
		plainAnswers(30).map((answer) => {
			const ageIndex = 1 + Math.floor(Number(answer.age) / 25);
			const incomeIndex = 1 + Math.floor(Number(answer.income) / 25000);
			return `${ageLabels[ageIndex]}|${incomeLabels[incomeIndex]}`;
		})
	);
	let pointsInEmptyCells = 0;
	// One empty cell shows up with probability ~0.18; over 5 x 20 empty cells a miss is ~1e-9.
	for (let attempt = 0; attempt < 5; attempt++) {
		const attemptSurveyId = attempt === 0 ? surveyId : await createTestSurvey();
		await insertAnswers(attemptSurveyId, plainAnswers(30));
		const snapshot = await freezeResults(attemptSurveyId);
		for (const dimension of snapshot.aggregatedData.dimensions) {
			expect(dimension.plusMinus).toBe(noiseInterval90(8, 2 * 2 * 2));
			for (const point of dimension.points) {
				expect(Number.isInteger(point.count)).toBe(true);
				expect(point.count).toBeGreaterThan(0);
			}
		}
		const scatter = snapshot.aggregatedData.dimensions[0];
		for (const point of scatter.points) {
			expect(ageLabels).toContain(point.x);
			expect(incomeLabels).toContain(point.y);
			if (!answeredCells.has(`${point.x}|${point.y}`)) pointsInEmptyCells++;
		}
	}
	expect(pointsInEmptyCells).toBeGreaterThan(0);
});

test('noise is drawn once and stored', async () => {
	await insertAnswers(surveyId, plainAnswers(30));
	await freezeResults(surveyId);
	const first = await loadSurveyResults(surveyId);
	const second = await loadSurveyResults(surveyId);
	expect(first.state).toBe('ready');
	expect(second).toEqual(first);
});

test('noise budget splits across views', async () => {
	// Same ε for both; a single view needs ε 2 to pass the ± 2 floor.
	const oneView: SurveyConfig = { ...config, dimensions: [], distributions: ['channel'], epsilon: 2 };
	const fiveViews: SurveyConfig = { ...config, distributions: ['channel', 'age', 'income'], epsilon: 2 };
	const plusMinusFor = async (surveyConfig: SurveyConfig) => {
		const targetSurveyId = await createTestSurvey(surveyConfig);
		await insertAnswers(targetSurveyId, plainAnswers(12));
		const snapshot = await freezeResults(targetSurveyId);
		return snapshot.aggregatedData.categories[0].plusMinus;
	};
	expect(await plusMinusFor(fiveViews)).toBeGreaterThan(await plusMinusFor(oneView));
});

test('no correlation, suppression or raw values in the snapshot', async () => {
	await insertAnswers(surveyId, plainAnswers(30));
	const snapshot = await freezeResults(surveyId);
	const [row] = await answerDb
		.select()
		.from(resultSnapshots)
		.where(eq(resultSnapshots.id, snapshot.id));
	const json = JSON.stringify(row.data);
	expect(json).not.toContain('correlation');
	expect(json).not.toContain('suppressed');
	for (const rawValue of ['30000', '40000', '"age":', '"income":']) {
		expect(json).not.toContain(rawValue);
	}
});

test('distributions cover only configured questions with every label in fixed order', async () => {
	const surveyConfig: SurveyConfig = { ...config, distributions: ['income', 'channel'] };
	const targetSurveyId = await createTestSurvey(surveyConfig);
	await insertAnswers(targetSurveyId, plainAnswers(15));
	const snapshot = await freezeResults(targetSurveyId);
	const categories = snapshot.aggregatedData.categories;
	expect(categories.map((category) => category.questionId)).toEqual(['income', 'channel']);
	expect(categories[0].entries.map((entry) => entry.label)).toEqual(
		labelsForQuestion(surveyConfig.questions[1])
	);
	expect(categories[1].entries.map((entry) => entry.label)).toEqual([
		'Gallery',
		'Online',
		'rare_category'
	]);
	for (const category of categories) {
		expect(category.plusMinus).toBe(noiseInterval90(8, 2 * 4 * 2));
		for (const entry of category.entries) {
			expect(Number.isInteger(entry.count)).toBe(true);
			expect(entry.count).toBeGreaterThanOrEqual(0);
		}
	}
	expect(snapshot.aggregatedData.epsilon).toBe(4);
});

test('bubble size is a noisy mean, an integer within the range', async () => {
	const surveyConfig: SurveyConfig = {
		questions: [
			{ id: 'group', text: 'Group', type: 'single-choice', options: ['A', 'B'] },
			{ id: 'kind', text: 'Kind', type: 'single-choice', options: ['p', 'q'] },
			{ id: 'amount', text: 'Amount', type: 'range', range: { min: 1, max: 10 } }
		],
		dimensions: [{ xAxis: 'group', yAxis: 'kind', sizeAxis: 'amount', chartType: 'bubble' }],
		visualizations: [],
		distributions: [],
		epsilon: 4
	};
	const targetSurveyId = await createTestSurvey(surveyConfig);
	await insertAnswers(
		targetSurveyId,
		Array.from({ length: 40 }, (_, index) => ({
			group: index % 2 === 0 ? 'A' : 'B',
			kind: index % 4 < 2 ? 'p' : 'q',
			amount: 1 + (index % 10)
		}))
	);
	const snapshot = await freezeResults(targetSurveyId);
	const bubble = snapshot.aggregatedData.dimensions[0];
	expect(bubble.sizeAxis).toBe('amount');
	expect(bubble.points.length).toBeGreaterThan(0);
	for (const point of bubble.points) {
		expect(Number.isInteger(point.size)).toBe(true);
		expect(point.size).toBeGreaterThanOrEqual(1);
		expect(point.size).toBeLessThanOrEqual(10);
	}
});

test('bubble size skips respondents without a size value instead of pulling toward min', async () => {
	const surveyConfig: SurveyConfig = {
		questions: [
			{ id: 'group', text: 'Group', type: 'single-choice', options: ['A', 'B'] },
			{ id: 'kind', text: 'Kind', type: 'single-choice', options: ['p', 'q'] },
			{ id: 'amount', text: 'Amount', type: 'range', range: { min: 0, max: 10 } }
		],
		dimensions: [
			{ xAxis: 'group', yAxis: 'kind', sizeAxis: 'amount', chartType: 'bubble' },
			{ xAxis: 'group', yAxis: 'kind', chartType: 'bar' }
		],
		visualizations: [],
		distributions: [],
		epsilon: 8
	};
	const targetSurveyId = await createTestSurvey(surveyConfig);
	// Cell A/p: 100 answer 8, 100 skip the size question. A min-biased mean would be 4.
	await insertAnswers(targetSurveyId, [
		...Array.from({ length: 100 }, () => ({ group: 'A', kind: 'p', amount: 8 })),
		...Array.from({ length: 100 }, () => ({ group: 'A', kind: 'p' }))
	]);
	const snapshot = await freezeResults(targetSurveyId);
	const [bubble, plain] = snapshot.aggregatedData.dimensions;
	const bubbleCell = bubble.points.find((point) => point.x === 'A' && point.y === 'p');
	const plainCell = plain.points.find((point) => point.x === 'A' && point.y === 'p');
	expect(Math.abs((bubbleCell?.size ?? 0) - 8)).toBeLessThanOrEqual(1);
	expect(bubbleCell?.count).toBeLessThan(150);
	expect(plainCell?.count).toBeGreaterThan(150);
});

test('multi-choice views cost one unit of sensitivity per option', () => {
	expect(
		viewSensitivity({ id: 'q', text: 'Q', type: 'single-choice', options: ['a', 'b', 'c'] })
	).toBe(1);
	expect(viewSensitivity({ id: 'q', text: 'Q', type: 'number', bins: [0, 10] })).toBe(1);
	expect(
		viewSensitivity({ id: 'q', text: 'Q', type: 'multi-choice', options: ['a', 'b', 'c'] })
	).toBe(3);
});

test('a label is never published twice, even for a config that bypassed validation', () => {
	const unvalidated: SurveyConfig = {
		questions: [
			{ id: 'pick', text: 'Pick', type: 'single-choice', options: ['A', 'A', 'B'] },
			{ id: 'amount', text: 'Amount', type: 'number', bins: [1000, 1040, 1080] }
		],
		dimensions: [{ xAxis: 'pick', yAxis: 'amount', chartType: 'bar' }],
		visualizations: [],
		distributions: ['pick', 'amount'],
		epsilon: 2
	};
	const answers = Array.from({ length: 12 }, (_, index) => ({
		pick: index % 2 === 0 ? 'A' : 'B',
		amount: 1000 + index * 10
	}));
	const result = aggregate(unvalidated, answers);
	for (const category of result.categories) {
		const labels = category.entries.map((entry) => entry.label);
		expect(new Set(labels).size).toBe(labels.length);
	}
	const cells = result.dimensions[0].points.map((point) => `${point.x}|${point.y}`);
	expect(new Set(cells).size).toBe(cells.length);
});

test('a legacy snapshot without epsilon is never served', async () => {
	// v1 shape: exact counts, no noise, no epsilon; the v1 config had no bins either.
	const [legacy] = await answerDb
		.insert(surveys)
		.values({
			title: 'Legacy',
			config: { questions: [{ id: 'age', text: 'Age', type: 'number' }], dimensions: [], visualizations: [] },
			status: 'closed',
			thresholdMet: true
		})
		.returning({ id: surveys.id });
	await answerDb.insert(resultSnapshots).values({
		surveyId: legacy.id,
		data: { responseCount: 12, dimensions: [], categories: [{ questionId: 'age', entries: [] }] }
	});
	const results = await loadSurveyResults(legacy.id);
	expect(results.state).toBe('waiting');
	expect(results).toMatchObject({
		note: 'Diese Umfrage stammt aus einer älteren Version und wird nicht mehr angezeigt.'
	});
	expect(JSON.stringify(results)).not.toContain('"entries"');
});
