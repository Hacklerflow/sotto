import { randomBytes, randomUUID } from 'node:crypto';
import { count, eq, sql } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { identityDb } from './identity-db';
import { invitations, signingGrants, surveyCreators, surveySigningKeys, users } from '../../../drizzle/identity-schema';
import { responses, resultSnapshots, surveyPublicKeys, surveys } from '../../../drizzle/answer-schema';
import { lockSurveyInvitations, type IdentityTransaction } from './survey-invitation-lock';
import { generateSurveyKeyMaterial } from './blind-signer';
import type { Survey, SurveyConfig } from '../types/survey';

export type Invitation = typeof invitations.$inferSelect;

const ADMIN_CREATOR = 'admin';

function generateToken(): string {
	return `${randomUUID()}.${randomBytes(32).toString('hex')}`;
}

export async function createSurvey(title: string, config: SurveyConfig): Promise<Survey> {
	const [row] = await answerDb
		.insert(surveys)
		.values({ title, config, status: 'open' })
		.returning();
	try {
		const keys = await generateSurveyKeyMaterial();
		await answerDb.insert(surveyPublicKeys).values({ surveyId: row.id, publicKey: keys.publicKey });
		await identityDb.insert(surveyCreators).values({ surveyId: row.id, creator: ADMIN_CREATOR });
		await identityDb
			.insert(surveySigningKeys)
			.values({ surveyId: row.id, privateKey: keys.privateKey });
	} catch (error) {
		await answerDb.delete(surveyPublicKeys).where(eq(surveyPublicKeys.surveyId, row.id));
		await identityDb.delete(surveyCreators).where(eq(surveyCreators.surveyId, row.id));
		await answerDb.delete(surveys).where(eq(surveys.id, row.id));
		throw error;
	}
	return { ...row, config: row.config as SurveyConfig };
}

export interface Invitee {
	email: string;
	name: string;
}

// Grants are deleted at freeze, so the grant check alone would reopen invitations afterwards;
// the frozen flag closes that gap.
async function assertInvitationsOpen(
	transaction: IdentityTransaction,
	surveyId: string
): Promise<void> {
	const [grant] = await transaction
		.select({ userId: signingGrants.userId })
		.from(signingGrants)
		.where(eq(signingGrants.surveyId, surveyId))
		.limit(1);
	const [survey] = await answerDb
		.select({ thresholdMet: surveys.thresholdMet })
		.from(surveys)
		.where(eq(surveys.id, surveyId));
	if (grant || survey?.thresholdMet) throw new Error('invitations locked');
}

export async function createInvitations(
	surveyId: string,
	invitees: Invitee[]
): Promise<Invitation[]> {
	const [creator] = await identityDb
		.select()
		.from(surveyCreators)
		.where(eq(surveyCreators.surveyId, surveyId));
	if (!creator) throw new Error('survey not found');
	const nameByEmail = new Map<string, string>();
	for (const invitee of invitees) {
		const email = invitee.email.trim().toLowerCase();
		if (email.length === 0) continue;
		const name = invitee.name.trim();
		if (name.length === 0) throw new Error('invitee name required');
		if (!nameByEmail.has(email)) nameByEmail.set(email, name);
	}
	if (nameByEmail.size === 0) return [];
	return identityDb.transaction(async (transaction) => {
		await lockSurveyInvitations(transaction, surveyId);
		await assertInvitationsOpen(transaction, surveyId);
		return transaction
			.insert(invitations)
			.values(
				[...nameByEmail].map(([email, name]) => ({ surveyId, email, name, token: generateToken() }))
			)
			.returning();
	});
}

// No 'redeemed' state: the admin holds every token, so the public page must not tell whether
// one was already used. That distinction only surfaces when redeeming.
export type InvitationStatus = 'known' | 'unknown';

export interface InvitationInfo {
	status: InvitationStatus;
	surveyId: string | null;
	surveyTitle: string | null;
}

export async function getInvitationInfo(token: string): Promise<InvitationInfo> {
	const [existing] = await identityDb
		.select({ surveyId: invitations.surveyId })
		.from(invitations)
		.where(eq(invitations.token, token));
	if (!existing) return { status: 'unknown', surveyId: null, surveyTitle: null };
	const survey = await getSurveyById(existing.surveyId);
	return { status: 'known', surveyId: existing.surveyId, surveyTitle: survey?.title ?? null };
}

// Called after a freeze: who opened the survey must not outlive it. Takes the advisory lock so a
// grant whose signing checked the status just before the freeze committed is deleted as well.
export async function deleteSigningGrants(surveyId: string): Promise<void> {
	await identityDb.transaction(async (transaction) => {
		await lockSurveyInvitations(transaction, surveyId);
		await transaction.delete(signingGrants).where(eq(signingGrants.surveyId, surveyId));
	});
}

export async function getInvitationStatus(token: string): Promise<InvitationStatus> {
	const info = await getInvitationInfo(token);
	return info.status;
}

export async function redeemInvitation(
	token: string
): Promise<{ userId: string; surveyId: string }> {
	return identityDb.transaction(async (transaction) => {
		const [claimed] = await transaction
			.update(invitations)
			.set({ redeemed: true })
			.where(sql`${invitations.token} = ${token} AND ${invitations.redeemed} = false`)
			.returning();
		if (!claimed) {
			const [existing] = await transaction
				.select({ id: invitations.id })
				.from(invitations)
				.where(eq(invitations.token, token));
			throw new Error(existing ? 'Invitation already redeemed' : 'Invalid invitation');
		}
		await transaction.insert(users).values({ email: claimed.email }).onConflictDoNothing();
		const [user] = await transaction.select().from(users).where(eq(users.email, claimed.email));
		return { userId: user.id, surveyId: claimed.surveyId };
	});
}

export async function getSurveyById(
	surveyId: string
): Promise<Survey | null> {
	const [row] = await answerDb.select().from(surveys).where(eq(surveys.id, surveyId));
	return row ? { ...row, config: row.config as SurveyConfig } : null;
}

export async function listSurveys(): Promise<Survey[]> {
	const rows = await answerDb.select().from(surveys);
	return rows.map((row) => ({ ...row, config: row.config as SurveyConfig }));
}

// After the freeze the raw rows are gone; the published snapshot is then the only count left.
export async function getFrozenResponseCount(surveyId: string): Promise<number | null> {
	const [row] = await answerDb
		.select({ data: resultSnapshots.data })
		.from(resultSnapshots)
		.where(eq(resultSnapshots.surveyId, surveyId))
		.limit(1);
	return row ? (row.data as { responseCount: number }).responseCount : null;
}

// The only function that reads both databases; it returns counts only, never identities.
export async function getSurveyProgress(
	surveyId: string
): Promise<{ invited: number; responded: number }> {
	const [invited] = await identityDb
		.select({ value: count() })
		.from(invitations)
		.where(eq(invitations.surveyId, surveyId));
	const [responded] = await answerDb
		.select({ value: count() })
		.from(responses)
		.where(eq(responses.surveyId, surveyId));
	const frozenCount = await getFrozenResponseCount(surveyId);
	return { invited: invited.value, responded: frozenCount ?? responded.value };
}
