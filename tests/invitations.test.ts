import { afterAll, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import {
	createInvitations,
	createSurvey,
	deleteSigningGrants,
	getInvitationInfo,
	getSurveyProgress,
	redeemInvitation
} from '../src/lib/server/invitations';
import { signingGrants, surveyCreators, users } from '../drizzle/identity-schema';
import { responses, resultSnapshots, surveys } from '../drizzle/answer-schema';
import type { SurveyConfig } from '../src/lib/types/survey';

const defaultConfig: SurveyConfig = {
	questions: [{ id: 'q1', text: 'Q1', type: 'single-choice', options: ['a', 'b'] }],
	dimensions: [],
	visualizations: [],
	distributions: ['q1'],
	epsilon: 6
};

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

test('createSurvey writes to both databases with the same id', async () => {
	const survey = await createSurvey('Test', defaultConfig);
	const [answerRow] = await answerDb.select().from(surveys).where(eq(surveys.id, survey.id));
	const [identityRow] = await identityDb
		.select()
		.from(surveyCreators)
		.where(eq(surveyCreators.surveyId, survey.id));
	expect(answerRow.title).toBe('Test');
	expect(identityRow.surveyId).toBe(survey.id);
});

test('createInvitations generates unique tokens per email', async () => {
	const survey = await createSurvey('Test', defaultConfig);
	const invites = await createInvitations(survey.id, [
		{ email: 'a@test.com', name: 'A' },
		{ email: 'b@test.com', name: 'B' }
	]);
	expect(invites).toHaveLength(2);
	expect(invites[0].token).not.toBe(invites[1].token);
});

test('createInvitations rejects unknown survey', async () => {
	await expect(
		createInvitations('00000000-0000-4000-8000-000000000000', [{ email: 'a@test.com', name: 'A' }])
	).rejects.toThrow('survey not found');
});

test('redeemInvitation creates user and marks token used', async () => {
	const survey = await createSurvey('Test', defaultConfig);
	const [invite] = await createInvitations(survey.id, [{ email: `a-${survey.id}@test.com`, name: 'A' }]);
	const session = await redeemInvitation(invite.token);
	expect(session.userId).toBeDefined();
	expect(session.surveyId).toBe(survey.id);
});

test('redeemInvitation rejects already-used token', async () => {
	const survey = await createSurvey('Test', defaultConfig);
	const [invite] = await createInvitations(survey.id, [{ email: `b-${survey.id}@test.com`, name: 'B' }]);
	await redeemInvitation(invite.token);
	await expect(redeemInvitation(invite.token)).rejects.toThrow('already redeemed');
});

test('redeemInvitation rejects unknown token', async () => {
	await expect(redeemInvitation('nope')).rejects.toThrow('Invalid invitation');
});

test('redeemInvitation reuses the user for the same email across surveys', async () => {
	const email = `shared-${crypto.randomUUID()}@test.com`;
	const first = await createSurvey('One', defaultConfig);
	const second = await createSurvey('Two', defaultConfig);
	const [inviteOne] = await createInvitations(first.id, [{ email, name: 'Shared' }]);
	const [inviteTwo] = await createInvitations(second.id, [{ email, name: 'Shared' }]);
	const sessionOne = await redeemInvitation(inviteOne.token);
	const sessionTwo = await redeemInvitation(inviteTwo.token);
	expect(sessionOne.userId).toBe(sessionTwo.userId);
});

test('getSurveyProgress counts invitations and responses separately', async () => {
	const survey = await createSurvey('Progress', defaultConfig);
	await createInvitations(survey.id, [
		{ email: 'p1@test.com', name: 'P1' },
		{ email: 'p2@test.com', name: 'P2' },
		{ email: 'p3@test.com', name: 'P3' }
	]);
	await answerDb
		.insert(responses)
		.values({ surveyId: survey.id, blindSignature: 'sig', answers: {} });
	expect(await getSurveyProgress(survey.id)).toEqual({ invited: 3, responded: 1 });
});

test('getSurveyProgress takes the response count from the snapshot once frozen', async () => {
	const survey = await createSurvey('Frozen progress', defaultConfig);
	await createInvitations(survey.id, [{ email: 'f1@test.com', name: 'F1' }]);
	await answerDb.insert(resultSnapshots).values({
		surveyId: survey.id,
		data: { responseCount: 14, epsilon: 6, dimensions: [], categories: [] }
	});
	await answerDb.update(surveys).set({ status: 'closed' }).where(eq(surveys.id, survey.id));
	expect(await getSurveyProgress(survey.id)).toEqual({ invited: 1, responded: 14 });
});

test('invite load does not reveal redemption', async () => {
	const survey = await createSurvey('Oracle', defaultConfig);
	const [invite] = await createInvitations(survey.id, [{ email: `oracle-${survey.id}@test.com`, name: 'Oracle' }]);
	const before = await getInvitationInfo(invite.token);
	await redeemInvitation(invite.token);
	const after = await getInvitationInfo(invite.token);
	expect(after).toEqual(before);
	expect(after).toEqual({ status: 'known', surveyId: survey.id, surveyTitle: 'Oracle' });
	expect((await getInvitationInfo('nope')).status).toBe('unknown');
});

test('freeze removes signing grants', async () => {
	const survey = await createSurvey('Grants', defaultConfig);
	const other = await createSurvey('Other grants', defaultConfig);
	const [user] = await identityDb
		.insert(users)
		.values({ email: `grants-${survey.id}@test.com` })
		.returning();
	await identityDb.insert(signingGrants).values([
		{ userId: user.id, surveyId: survey.id },
		{ userId: user.id, surveyId: other.id }
	]);
	await deleteSigningGrants(survey.id);
	const remaining = await identityDb.select().from(signingGrants).where(eq(signingGrants.userId, user.id));
	expect(remaining.map((row) => row.surveyId)).toEqual([other.id]);
});

test('invitations lock after first signature', async () => {
	const survey = await createSurvey('Lock', defaultConfig);
	const [invite] = await createInvitations(survey.id, [
		{ email: `lock-${survey.id}@test.com`, name: 'Lock' }
	]);
	const { userId } = await redeemInvitation(invite.token);
	await identityDb.insert(signingGrants).values({ userId, surveyId: survey.id });
	await expect(
		createInvitations(survey.id, [{ email: `late-${survey.id}@test.com`, name: 'Late' }])
	).rejects.toThrow('invitations locked');
});

test('invitations stay locked after freeze removed the grants', async () => {
	const survey = await createSurvey('Frozen lock', defaultConfig);
	await answerDb.update(surveys).set({ thresholdMet: true }).where(eq(surveys.id, survey.id));
	await expect(
		createInvitations(survey.id, [{ email: `late-${survey.id}@test.com`, name: 'Late' }])
	).rejects.toThrow('invitations locked');
});

test('invitee name required', async () => {
	const survey = await createSurvey('Name', defaultConfig);
	await expect(
		createInvitations(survey.id, [{ email: `n-${survey.id}@test.com`, name: '  ' }])
	).rejects.toThrow('invitee name required');
});
