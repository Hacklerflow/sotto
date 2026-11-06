import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign } from '../src/lib/server/blind-signer';
import { createInvitations, createSurvey, redeemInvitation } from '../src/lib/server/invitations';
import { acceptSubmission, clearPoolForTests } from '../src/lib/server/mix-pool';
import { signingGrants } from '../drizzle/identity-schema';
import { POST } from '../src/routes/api/admin/surveys/[id]/freeze/+server';
import { config, insertAnswers, plainAnswers } from './aggregation-fixtures';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { getSurveyPublicKey } from '../src/lib/server/blind-signer';

const suite = RSABSSA.SHA384.PSS.Deterministic();

beforeEach(() => {
	clearPoolForTests();
	process.env.ADMIN_SECRET = 'freeze-test-secret';
});

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

function callFreeze(surveyId: string) {
	const request = new Request('http://localhost', {
		method: 'POST',
		headers: { authorization: 'Bearer freeze-test-secret' }
	});
	return POST({ request, params: { id: surveyId } } as Parameters<typeof POST>[0]);
}

async function signAndPool(surveyId: string): Promise<void> {
	const [invitation] = await createInvitations(surveyId, [
		{ email: `freeze-${crypto.randomUUID()}@test.com`, name: 'Freeze' }
	]);
	const { userId } = await redeemInvitation(invitation.token);
	const publicKey = await crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from((await getSurveyPublicKey(surveyId)) as string, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const message = crypto.getRandomValues(new Uint8Array(32));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);
	const blindSignature = await blindSign(blindedMsg, surveyId, userId);
	const signature = await suite.finalize(publicKey, message, blindSignature, inv);
	await acceptSubmission(surveyId, signature, message, { channel: 'Online' });
}

test('endpoint freezes 9 stored + 1 pooled answer and deletes signing grants', async () => {
	const survey = await createSurvey('Endpoint', config);
	await insertAnswers(survey.id, plainAnswers(9));
	await signAndPool(survey.id);
	expect(await identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id))).toHaveLength(1);
	const response = await callFreeze(survey.id);
	expect(response.status).toBe(200);
	expect((await response.json()).snapshot.aggregatedData.responseCount).toBe(10);
	expect(await identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id))).toHaveLength(0);
});

test('endpoint maps threshold failure to 409', async () => {
	const survey = await createSurvey('Below', config);
	await insertAnswers(survey.id, plainAnswers(5));
	const response = await callFreeze(survey.id);
	expect(response.status).toBe(409);
	expect((await response.json()).error).toBe('Anonymity threshold not met');
});

test('a failing grant cleanup keeps the freeze successful and logs no identity', async () => {
	const survey = await createSurvey('Cleanup', config);
	await insertAnswers(survey.id, plainAnswers(12));
	// The grant cleanup runs in an identity transaction (it takes the invitation lock).
	const spy = vi.spyOn(identityDb, 'transaction').mockRejectedValue(new Error('boom@secret.example'));
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		const response = await callFreeze(survey.id);
		expect(response.status).toBe(200);
		expect(log).toHaveBeenCalled();
		expect(JSON.stringify(log.mock.calls)).not.toContain('secret.example');
	} finally {
		spy.mockRestore();
		log.mockRestore();
	}
});

test('a retried freeze completes a grant cleanup that failed the first time', async () => {
	const survey = await createSurvey('Retry', config);
	await insertAnswers(survey.id, plainAnswers(9));
	await signAndPool(survey.id);
	const grants = () => identityDb.select().from(signingGrants).where(eq(signingGrants.surveyId, survey.id));
	const spy = vi.spyOn(identityDb, 'transaction').mockRejectedValueOnce(new Error('cleanup down'));
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		expect((await callFreeze(survey.id)).status).toBe(200);
	} finally {
		spy.mockRestore();
		log.mockRestore();
	}
	expect(await grants()).toHaveLength(1);
	const retry = await callFreeze(survey.id);
	expect(retry.status).toBe(409);
	expect(await grants()).toHaveLength(0);
});
