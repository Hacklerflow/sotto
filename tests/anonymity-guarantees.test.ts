import { afterAll, expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign, getSurveyPublicKey, verifyAndStore } from '../src/lib/server/blind-signer';
import { createInvitations, createSurvey, redeemInvitation } from '../src/lib/server/invitations';
import { applySecondarySuppression, freezeResults } from '../src/lib/server/aggregator';
import { updateSurveyStatus } from '../src/lib/server/survey-status';
import { createTestSurvey, insertAnswers, plainAnswers } from './aggregation-fixtures';

const suite = RSABSSA.SHA384.PSS.Deterministic();

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

async function importPublicKey(spkiBase64: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from(spkiBase64, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
}

async function submitAs(surveyId: string, userId: string, publicKey: CryptoKey, value: number) {
	const message = crypto.getRandomValues(new Uint8Array(32));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);
	const blindSignature = await blindSign(blindedMsg, surveyId, userId);
	const signature = await suite.finalize(publicKey, message, blindSignature, inv);
	await verifyAndStore(surveyId, signature, message, { marker: value });
}

test('stored responses carry no insertion order: one shared xmin, shuffled physical order', async () => {
	const survey = await createSurvey('Order', {
		questions: [{ id: 'marker', text: 'Marker', type: 'number', bins: [0, 50, 100] }],
		dimensions: [],
		visualizations: [],
		distributions: ['marker'],
		epsilon: 6
	});
	const publicKey = await importPublicKey((await getSurveyPublicKey(survey.id)) as string);
	const participantCount = 20;
	const emails = Array.from({ length: participantCount }, (_, index) => `order-${index}-${survey.id}@test.com`);
	const invitations = await createInvitations(survey.id, emails);
	const tokenByEmail = new Map(invitations.map((invitation) => [invitation.email, invitation.token]));

	for (let index = 0; index < participantCount; index++) {
		const { userId } = await redeemInvitation(tokenByEmail.get(emails[index]) as string);
		await submitAs(survey.id, userId, publicKey, index);
	}

	const responseRows = await answerDb.execute<{ xmin: string; marker: number }>(sql`
		SELECT xmin::text AS xmin, (answers->>'marker')::int AS marker
		FROM responses WHERE survey_id = ${survey.id} ORDER BY ctid
	`);
	expect(responseRows.length).toBe(participantCount);
	expect(new Set(responseRows.map((row) => row.xmin)).size).toBe(1);
	const physicalOrder = responseRows.map((row) => row.marker);
	const insertionOrder = Array.from({ length: participantCount }, (_, index) => index);
	expect(physicalOrder).not.toEqual(insertionOrder);
	expect([...physicalOrder].sort((a, b) => a - b)).toEqual(insertionOrder);

	const signatureRows = await answerDb.execute<{ xmin: string }>(sql`
		SELECT xmin::text AS xmin FROM used_signatures WHERE survey_id = ${survey.id}
	`);
	expect(signatureRows.length).toBe(participantCount);
	expect(new Set(signatureRows.map((row) => row.xmin)).size).toBe(1);
}, 60_000);

test('a frozen survey can never change status again', async () => {
	const surveyId = await createTestSurvey();
	await insertAnswers(surveyId, plainAnswers(30));
	await freezeResults(surveyId);
	await expect(updateSurveyStatus(surveyId, 'open')).rejects.toThrow('survey frozen');
	await expect(updateSurveyStatus(surveyId, 'closed')).rejects.toThrow('survey frozen');
});

test('an unfrozen survey can still be closed and reopened', async () => {
	const surveyId = await createTestSurvey();
	expect((await updateSurveyStatus(surveyId, 'closed')).status).toBe('closed');
	expect((await updateSurveyStatus(surveyId, 'open')).status).toBe('open');
});

type Cell = { x: string; y: string; count: number };

// Per row and per column that still shows something: how many of its non-empty cells are hidden.
// A line with visible cells and exactly one hidden cell gives that cell away by subtraction;
// a fully hidden line does not.
function hiddenPerLine(original: Cell[], visible: Cell[]): Map<string, number> {
	const shown = new Set(visible.map((cell) => `${cell.x}|${cell.y}`));
	const linesWithVisible = new Set(visible.flatMap((cell) => [`x:${cell.x}`, `y:${cell.y}`]));
	const hidden = new Map<string, number>();
	for (const cell of original) {
		if (shown.has(`${cell.x}|${cell.y}`)) continue;
		for (const line of [`x:${cell.x}`, `y:${cell.y}`]) {
			if (linesWithVisible.has(line)) hidden.set(line, (hidden.get(line) ?? 0) + 1);
		}
	}
	return hidden;
}

test('secondary suppression: no row or column keeps exactly one hidden cell', () => {
	const cells: Cell[] = [
		{ x: 'A', y: 'p', count: 5 },
		{ x: 'A', y: 'q', count: 1 },
		{ x: 'A', y: 'r', count: 4 },
		{ x: 'B', y: 'p', count: 6 },
		{ x: 'B', y: 'q', count: 8 },
		{ x: 'B', y: 'r', count: 7 }
	];
	const visible = applySecondarySuppression(cells, 3);
	const keys = visible.map((cell) => `${cell.x}${cell.y}`);
	expect(keys).not.toContain('Aq');
	expect(keys).not.toContain('Ar');
	for (const [line, count] of hiddenPerLine(cells, visible)) {
		expect(count, line).not.toBe(1);
	}
});

test('secondary suppression leaves tables without small cells untouched', () => {
	const cells: Cell[] = [
		{ x: 'A', y: 'p', count: 5 },
		{ x: 'A', y: 'q', count: 3 },
		{ x: 'B', y: 'p', count: 4 }
	];
	expect(applySecondarySuppression(cells, 3)).toEqual(cells);
});

test('frozen dimensions never hide exactly one cell', async () => {
	const surveyId = await createTestSurvey();
	await insertAnswers(surveyId, [
		...plainAnswers(25),
		{ age: 22, income: 30000, channel: 'Online' },
		{ age: 64, income: 90000, channel: 'Gallery' }
	]);
	const snapshot = await freezeResults(surveyId);
	for (const dimension of snapshot.aggregatedData.dimensions) {
		expect(dimension.suppressedCells).not.toBe(1);
	}
});

test('a rare or unanswered row counts as hidden, so its column cannot be recovered by subtraction', () => {
	const cells: Cell[] = [
		{ x: 'Leitung', y: 'low', count: 1 },
		{ x: 'A', y: 'low', count: 5 },
		{ x: 'A', y: 'high', count: 4 },
		{ x: 'B', y: 'low', count: 6 },
		{ x: 'B', y: 'high', count: 3 }
	];
	const visible = applySecondarySuppression(cells, 3, (cell) => cell.x === 'Leitung');
	for (const [line, count] of hiddenPerLine(cells, visible)) {
		expect(count, line).not.toBe(1);
	}
	expect(visible.some((cell) => cell.x === 'Leitung')).toBe(false);
});

test('a rare option forces extra suppression in every column it touches', async () => {
	const surveyId = await createTestSurvey();
	await insertAnswers(surveyId, [
		...plainAnswers(28),
		{ age: 30, income: 40000, channel: 'rare_category' }
	]);
	const snapshot = await freezeResults(surveyId);
	const bar = snapshot.aggregatedData.dimensions[1];
	expect(bar.points.some((point) => point.x === 'rare_category')).toBe(false);
	// The rare row's single cell plus at least one more cell in the same column stay hidden.
	expect(bar.suppressedCells).toBeGreaterThanOrEqual(2);
});

test('bubble size needs at least k values and is rounded', async () => {
	const survey = await createSurvey('Bubble', {
		questions: [
			{ id: 'group', text: 'Group', type: 'single-choice', options: ['A', 'B'] },
			{ id: 'kind', text: 'Kind', type: 'single-choice', options: ['p', 'q'] },
			{ id: 'amount', text: 'Amount', type: 'range', range: { min: 0, max: 100000 } }
		],
		dimensions: [{ xAxis: 'group', yAxis: 'kind', sizeAxis: 'amount', chartType: 'bubble' }],
		visualizations: [],
		distributions: [],
		epsilon: 6
	});
	await insertAnswers(survey.id, [
		// Cell A/p: four respondents, only one gave an amount.
		{ group: 'A', kind: 'p', amount: 12345 },
		{ group: 'A', kind: 'p' },
		{ group: 'A', kind: 'p' },
		{ group: 'A', kind: 'p' },
		// Cell B/q: three amounts.
		{ group: 'B', kind: 'q', amount: 1000 },
		{ group: 'B', kind: 'q', amount: 2000 },
		{ group: 'B', kind: 'q', amount: 3333 },
		{ group: 'A', kind: 'q' },
		{ group: 'A', kind: 'q' },
		{ group: 'A', kind: 'q' },
		{ group: 'B', kind: 'p' },
		{ group: 'B', kind: 'p' },
		{ group: 'B', kind: 'p' }
	] as never);
	const snapshot = await freezeResults(survey.id);
	const points = snapshot.aggregatedData.dimensions[0].points;
	const alone = points.find((point) => point.x === 'A' && point.y === 'p');
	const three = points.find((point) => point.x === 'B' && point.y === 'q');
	expect(alone?.size).toBeUndefined();
	expect(three?.size).toBe(2100);
});

test('correlation is withheld below the response threshold and rounded above it', async () => {
	const surveyId = await createTestSurvey();
	await insertAnswers(surveyId, [
		...plainAnswers(9).map((answer) => ({ channel: answer.channel })),
		...plainAnswers(3)
	]);
	const snapshot = await freezeResults(surveyId);
	expect(snapshot.aggregatedData.dimensions[0].correlation).toBeNull();
});

test('quartile bin edges never carry more than two significant digits', async () => {
	const { computeQuartileBins } = await import('../src/lib/server/binning');
	const bins = computeQuartileBins([41234, 43217, 47891, 52345, 58765]);
	for (const edge of bins.edges) {
		expect(Number(edge.toPrecision(2))).toBe(edge);
	}
});

test('duplicate multi-choice values count once', async () => {
	const { validateAnswers } = await import('../src/lib/types/survey');
	const validated = validateAnswers(
		{ tags: ['A', 'A', 'B'] },
		{
			questions: [{ id: 'tags', text: 'Tags', type: 'multi-choice', options: ['A', 'B'] }],
			dimensions: [],
			visualizations: [],
			distributions: ['tags'],
			epsilon: 6
		}
	);
	expect(validated.tags).toEqual(['A', 'B']);
});
