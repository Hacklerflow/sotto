import { afterAll, beforeEach, expect, test } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign, getSurveyPublicKey } from '../src/lib/server/blind-signer';
import { createInvitations, createSurvey, redeemInvitation } from '../src/lib/server/invitations';
import { surveys } from '../drizzle/answer-schema';
import { POST } from '../src/routes/api/admin/invitations/+server';
import { config } from './aggregation-fixtures';

const suite = RSABSSA.SHA384.PSS.Deterministic();

beforeEach(() => {
	process.env.ADMIN_SECRET = 'invitation-lock-secret';
});

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

async function blindedMessageFor(surveyId: string): Promise<Uint8Array> {
	const publicKey = await crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from((await getSurveyPublicKey(surveyId)) as string, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const { blindedMsg } = await suite.blind(publicKey, crypto.getRandomValues(new Uint8Array(32)));
	return blindedMsg;
}

async function transactionIdOf(table: string, column: string, value: string): Promise<number> {
	const result = await identityDb.execute(
		sql.raw(`select xmin::text::bigint as id from ${table} where ${column} = '${value}' limit 1`)
	);
	const row = result[0] as { id: string | number } | undefined;
	return row === undefined ? -1 : Number(row.id);
}

test('invitation and first signature are serialized: no invitee appears after the first grant', async () => {
	for (let iteration = 0; iteration < 20; iteration++) {
		const survey = await createSurvey('Race', config);
		const [first] = await createInvitations(survey.id, [
			{ email: `first-${survey.id}@test.com`, name: 'Erste' }
		]);
		const { userId } = await redeemInvitation(first.token);
		const blinded = await blindedMessageFor(survey.id);
		const strangerEmail = `stranger-${survey.id}@test.com`;
		const [inviteResult, signResult] = await Promise.allSettled([
			createInvitations(survey.id, [{ email: strangerEmail, name: 'Fremder' }]),
			blindSign(blinded, survey.id, userId)
		]);
		expect(signResult.status).toBe('fulfilled');
		if (inviteResult.status === 'rejected') {
			expect(String(inviteResult.reason)).toContain('invitations locked');
			continue;
		}
		// Invitation succeeded: it must have been written before the grant.
		const inviteTransaction = await transactionIdOf('invitations', 'email', strangerEmail);
		const grantTransaction = await transactionIdOf('signing_grants', 'survey_id', survey.id);
		expect(inviteTransaction).toBeGreaterThan(0);
		expect(inviteTransaction).toBeLessThan(grantTransaction);
	}
}, 60_000);

async function callInvitations(body: unknown): Promise<number | undefined> {
	const request = new Request('http://localhost', {
		method: 'POST',
		headers: { authorization: 'Bearer invitation-lock-secret' },
		body: JSON.stringify(body)
	});
	try {
		return (await POST({ request } as Parameters<typeof POST>[0])).status;
	} catch (thrown) {
		return (thrown as { status?: number }).status;
	}
}

test('endpoint: 409 for a locked survey (frozen)', async () => {
	const survey = await createSurvey('Locked', config);
	await answerDb.update(surveys).set({ thresholdMet: true }).where(eq(surveys.id, survey.id));
	expect(
		await callInvitations({ surveyId: survey.id, invitees: [{ email: 'x@test.com', name: 'X' }] })
	).toBe(409);
});

test('endpoint: 400 for blank name and malformed invitees', async () => {
	const survey = await createSurvey('Bad input', config);
	expect(
		await callInvitations({ surveyId: survey.id, invitees: [{ email: 'x@test.com', name: ' ' }] })
	).toBe(400);
	expect(await callInvitations({ surveyId: survey.id, invitees: [{ email: 'x@test.com' }] })).toBe(400);
	expect(await callInvitations({ surveyId: survey.id, invitees: ['x@test.com'] })).toBe(400);
	expect(await callInvitations({ surveyId: survey.id })).toBe(400);
});

test('endpoint: 201 for valid invitees', async () => {
	const survey = await createSurvey('Valid', config);
	expect(
		await callInvitations({ surveyId: survey.id, invitees: [{ email: 'v@test.com', name: 'V' }] })
	).toBe(201);
});
