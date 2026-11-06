import { afterAll, beforeEach, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign, getSurveyPublicKey } from '../src/lib/server/blind-signer';
import {
	acceptSubmission,
	clearPoolForTests,
	flushPool,
	submissionState
} from '../src/lib/server/mix-pool';
import {
	createInvitations,
	createSurvey,
	getSurveyProgress,
	redeemInvitation
} from '../src/lib/server/invitations';
import { responses, surveys } from '../drizzle/answer-schema';

const suite = RSABSSA.SHA384.PSS.Deterministic();

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

beforeEach(() => clearPoolForTests());

async function setup(participantCount: number) {
	const survey = await createSurvey('Pool', {
		questions: [{ id: 'q1', text: 'Q1', type: 'single-choice', options: ['a', 'b', 'c'] }],
		dimensions: [],
		visualizations: [],
		distributions: ['q1'],
		epsilon: 6
	});
	const publicKey = await crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from((await getSurveyPublicKey(survey.id)) as string, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const emails = Array.from({ length: participantCount }, (_, index) => `pool-${index}-${survey.id}@test.com`);
	const invitations = await createInvitations(survey.id, emails);
	const credentials = [];
	for (const invitation of invitations) {
		const { userId } = await redeemInvitation(invitation.token);
		const message = crypto.getRandomValues(new Uint8Array(32));
		const { blindedMsg, inv } = await suite.blind(publicKey, message);
		const blindSignature = await blindSign(blindedMsg, survey.id, userId);
		credentials.push({ signature: await suite.finalize(publicKey, message, blindSignature, inv), message });
	}
	return { surveyId: survey.id, credentials };
}

function hashOf(signature: Uint8Array): string {
	return createHash('sha256').update(signature).digest('hex');
}

async function storedCount(surveyId: string): Promise<number> {
	return (await answerDb.select().from(responses).where(eq(responses.surveyId, surveyId))).length;
}

test('first two submissions stay in the pool', async () => {
	const { surveyId, credentials } = await setup(2);
	for (const credential of credentials) {
		expect(await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' })).toBe('pooled');
	}
	expect(await storedCount(surveyId)).toBe(0);
	expect((await getSurveyProgress(surveyId)).responded).toBe(0);
});

test('third submission flushes all three in one transaction', async () => {
	const { surveyId, credentials } = await setup(3);
	const states = [];
	for (const credential of credentials) {
		states.push(await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'b' }));
	}
	expect(states).toEqual(['pooled', 'pooled', 'stored']);
	expect(await storedCount(surveyId)).toBe(3);
	const [{ distinct }] = await answerDb.execute<{ distinct: number }>(sql`
		SELECT count(DISTINCT xmin::text)::int AS distinct FROM responses WHERE survey_id = ${surveyId}
	`);
	expect(distinct).toBe(1);
	for (const credential of credentials) {
		expect(await submissionState(surveyId, hashOf(credential.signature))).toBe('stored');
	}
});

test('flushing twice writes the pool once', async () => {
	const { surveyId, credentials } = await setup(2);
	for (const credential of credentials) {
		await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' });
	}
	expect(await flushPool(surveyId)).toBe(2);
	expect(await storedCount(surveyId)).toBe(2);
	expect(await flushPool(surveyId)).toBe(0);
});

test('resubmitting a pooled credential is idempotent', async () => {
	const { surveyId, credentials } = await setup(1);
	const [credential] = credentials;
	expect(await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' })).toBe('pooled');
	expect(await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' })).toBe('pooled');
	expect(await flushPool(surveyId)).toBe(1);
	expect(await storedCount(surveyId)).toBe(1);
});

test('restart loses the pool, status reports unknown, resubmit works', async () => {
	const { surveyId, credentials } = await setup(1);
	const [credential] = credentials;
	await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' });
	expect(await submissionState(surveyId, hashOf(credential.signature))).toBe('pooled');
	clearPoolForTests();
	expect(await submissionState(surveyId, hashOf(credential.signature))).toBe('unknown');
	expect(await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' })).toBe('pooled');
});

test('stored credential cannot be submitted again', async () => {
	const { surveyId, credentials } = await setup(3);
	for (const credential of credentials) {
		await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' });
	}
	await expect(
		acceptSubmission(surveyId, credentials[0].signature, credentials[0].message, { q1: 'a' })
	).rejects.toThrow('signature already used');
});

test('submissions to a closed survey are rejected', async () => {
	const { surveyId, credentials } = await setup(1);
	await answerDb.update(surveys).set({ status: 'closed' }).where(eq(surveys.id, surveyId));
	await expect(
		acceptSubmission(surveyId, credentials[0].signature, credentials[0].message, { q1: 'a' })
	).rejects.toThrow('survey not open');
});

test('flush does not check survey status and discards nothing else', async () => {
	const { surveyId, credentials } = await setup(2);
	for (const credential of credentials) {
		await acceptSubmission(surveyId, credential.signature, credential.message, { q1: 'a' });
	}
	await answerDb.update(surveys).set({ status: 'closed' }).where(eq(surveys.id, surveyId));
	expect(await flushPool(surveyId)).toBe(2);
});
