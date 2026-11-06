import { sql } from 'drizzle-orm';
import type { identityDb } from './identity-db';

export type IdentityTransaction = Parameters<Parameters<typeof identityDb.transaction>[0]>[0];

// Serializes "create invitations" against "issue the first signing grant" per survey, so a
// stranger cannot be added to the names list after someone has started. Released at commit.
export async function lockSurveyInvitations(
	transaction: IdentityTransaction,
	surveyId: string
): Promise<void> {
	await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${surveyId}))`);
}
