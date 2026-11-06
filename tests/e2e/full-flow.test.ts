import { afterAll, beforeAll, expect, test } from 'vitest';
import { eq, getTableColumns } from 'drizzle-orm';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../../src/lib/server/answer-db';
import { identityDb } from '../../src/lib/server/identity-db';
import {
	createInvitations,
	createSurvey,
	getSurveyProgress,
	redeemInvitation,
	type Invitation
} from '../../src/lib/server/invitations';
import { blindSign, getSurveyPublicKey } from '../../src/lib/server/blind-signer';
import { acceptSubmission, clearPoolForTests, POOL_FLUSH_SIZE } from '../../src/lib/server/mix-pool';
import { POST as freezeEndpoint } from '../../src/routes/api/admin/surveys/[id]/freeze/+server';
import { loadSurveyResults } from '../../src/lib/server/results';
import {
	responses,
	resultSnapshots,
	surveyPublicKeys,
	surveys,
	usedSignatures
} from '../../drizzle/answer-schema';
import { invitations, signingGrants } from '../../drizzle/identity-schema';
import { base64ToBytes } from '../../src/lib/encoding';
import type { Survey, SurveyConfig } from '../../src/lib/types/survey';

const INVITED_COUNT = 15;
const SIGNING_COUNT = 12;
const SUBMITTING_COUNT = 11;
const suite = RSABSSA.SHA384.PSS.Deterministic();

const testConfig: SurveyConfig = {
	questions: [
		{ id: 'age', text: 'Alter', type: 'number', bins: [0, 25, 50, 75] },
		{ id: 'income', text: 'Einkommen', type: 'number', bins: [0, 25000, 50000, 75000] },
		{ id: 'channel', text: 'Kanal', type: 'single-choice', options: ['Gallery', 'Online'] }
	],
	dimensions: [
		{ xAxis: 'age', yAxis: 'income', chartType: 'scatter' },
		{ xAxis: 'channel', yAxis: 'age', chartType: 'bar' }
	],
	visualizations: [],
	distributions: ['channel'],
	epsilon: 6
};

function answersFor(index: number): Record<string, unknown> {
	return {
		age: 20 + (index % 5) * 10,
		income: 30000 + (index % 5) * 10000,
		channel: index % 2 === 0 ? 'Gallery' : 'Online'
	};
}

// Mirrors src/lib/client/blind-requester.ts without fetch/localStorage: blind locally, sign
// with the identity side, unblind locally. The answer side only ever sees signature and message.
async function obtainCredential(surveyId: string, userId: string) {
	const publicKeyBase64 = await getSurveyPublicKey(surveyId);
	if (!publicKeyBase64) throw new Error('missing public key');
	const publicKey = await crypto.subtle.importKey(
		'spki',
		base64ToBytes(publicKeyBase64),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const message = crypto.getRandomValues(new Uint8Array(32));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);
	const blindSignature = await blindSign(blindedMsg, surveyId, userId);
	const signature = await suite.finalize(publicKey, message, blindSignature, inv);
	return { signature, message };
}

let survey: Survey;
let issued: Invitation[];
let credentials: { signature: Uint8Array; message: Uint8Array }[];

beforeAll(async () => {
	clearPoolForTests();
	process.env.ADMIN_SECRET = 'e2e-secret';
	survey = await createSurvey('E2E Survey', testConfig);
	const emails = Array.from({ length: INVITED_COUNT }, (_, index) => `e2e-${survey.id}-${index}@example.test`);
	issued = await createInvitations(
		survey.id,
		emails.map((email, index) => ({ email, name: `Teilnehmer ${index}` }))
	);
});

afterAll(async () => {
	await answerDb.$client.end();
	await identityDb.$client.end();
});

function callFreeze(surveyId: string) {
	const request = new Request('http://localhost', {
		method: 'POST',
		headers: { authorization: 'Bearer e2e-secret' }
	});
	return freezeEndpoint({ request, params: { id: surveyId } } as Parameters<typeof freezeEndpoint>[0]);
}

async function storedResponseCount(surveyId: string): Promise<number> {
	return (await answerDb.select().from(responses).where(eq(responses.surveyId, surveyId))).length;
}

test('full flow: 15 invited with names, 12 sign, 11 submit through the pool, freeze', async () => {
	expect(issued).toHaveLength(INVITED_COUNT);

	const storedInvitations = await identityDb
		.select()
		.from(invitations)
		.where(eq(invitations.surveyId, survey.id));
	expect(storedInvitations.map((row) => row.name).sort()).toEqual(
		Array.from({ length: INVITED_COUNT }, (_, index) => `Teilnehmer ${index}`).sort()
	);

	credentials = [];
	for (const invitation of issued.slice(0, SIGNING_COUNT)) {
		const { userId, surveyId } = await redeemInvitation(invitation.token);
		expect(surveyId).toBe(survey.id);
		credentials.push(await obtainCredential(survey.id, userId));
	}
	expect(await identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id))).toHaveLength(
		SIGNING_COUNT
	);

	// The pool writes only whole bundles of POOL_FLUSH_SIZE: stored count moves 0,0,3,3,3,6,...
	for (const [index, { signature, message }] of credentials.slice(0, SUBMITTING_COUNT).entries()) {
		const state = await acceptSubmission(survey.id, signature, message, answersFor(index));
		const submitted = index + 1;
		const expectedStored = Math.floor(submitted / POOL_FLUSH_SIZE) * POOL_FLUSH_SIZE;
		expect(state).toBe(submitted === expectedStored ? 'stored' : 'pooled');
		expect(await storedResponseCount(survey.id)).toBe(expectedStored);
	}
	// 9 stored, 2 still in the pool.
	expect(await storedResponseCount(survey.id)).toBe(9);
	expect(await getSurveyProgress(survey.id)).toEqual({ invited: INVITED_COUNT, responded: 9 });

	const response = await callFreeze(survey.id);
	expect(response.status).toBe(200);
	const { snapshot } = await response.json();
	const data = snapshot.aggregatedData;
	expect(data.responseCount).toBe(SUBMITTING_COUNT);
	expect(data.epsilon).toBe(6);
	expect(data.dimensions).toHaveLength(2);
	expect(data.categories).toHaveLength(1);
	for (const view of [...data.dimensions, ...data.categories]) {
		expect(typeof view.plusMinus).toBe('number');
		expect(view.plusMinus).toBeGreaterThan(0);
	}

	// Raw rows, redeemed signatures and signing grants are gone after the freeze.
	expect(await storedResponseCount(survey.id)).toBe(0);
	expect(
		await answerDb.select().from(usedSignatures).where(eq(usedSignatures.surveyId, survey.id))
	).toHaveLength(0);
	expect(
		await identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id))
	).toHaveLength(0);
	expect(await getSurveyProgress(survey.id)).toEqual({ invited: INVITED_COUNT, responded: SUBMITTING_COUNT });

	// Same loader the results page uses (+page.server.ts).
	const results = await loadSurveyResults(survey.id);
	expect(results.state).toBe('ready');
	if (results.state === 'ready') expect(results.aggregatedData.responseCount).toBe(SUBMITTING_COUNT);
}, 30_000);

test('answer side holds nothing that links responses to users, independent of other surveys', async () => {
	// Schema level: no answer table has a column that could carry a person, a token or a moment.
	const forbidden = /user|email|name|token|invit|grant|created|updated|time|order|sequence/i;
	const answerTables = { surveys, responses, surveyPublicKeys, usedSignatures };
	for (const [tableName, table] of Object.entries(answerTables)) {
		for (const column of Object.values(getTableColumns(table))) {
			expect(column.name, `${tableName}.${column.name}`).not.toMatch(forbidden);
		}
	}
	// result_snapshots is stamped only at publication of the aggregate, never per answer.
	expect(Object.keys(getTableColumns(resultSnapshots)).sort()).toEqual(['data', 'frozenAt', 'id', 'surveyId']);

	// Data level, for this survey only: no raw rows or redeemed signatures survive the freeze,
	// and the identity side keeps no signing grants.
	expect(await storedResponseCount(survey.id)).toBe(0);
	expect(
		await answerDb.select().from(usedSignatures).where(eq(usedSignatures.surveyId, survey.id))
	).toHaveLength(0);
	expect(
		await identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id))
	).toHaveLength(0);

	// The snapshot contains only aggregates: no invitation id, e-mail, name or signature leaks in.
	const [snapshotRow] = await answerDb
		.select()
		.from(resultSnapshots)
		.where(eq(resultSnapshots.surveyId, survey.id));
	const serialized = JSON.stringify(snapshotRow.data);
	for (const invitation of issued) {
		expect(serialized).not.toContain(invitation.id);
		expect(serialized).not.toContain(invitation.email);
		expect(serialized).not.toContain(invitation.name);
		expect(serialized).not.toContain(invitation.token);
	}
});
