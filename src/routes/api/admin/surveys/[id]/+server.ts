import { eq } from 'drizzle-orm';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isAdminRequest } from '../../../../../lib/server/auth';
import { getSurveyById } from '../../../../../lib/server/invitations';
import { discardPool } from '../../../../../lib/server/mix-pool';
import { reclaimDeletedAnswers } from '../../../../../lib/server/aggregator';
import { answerDb } from '../../../../../lib/server/answer-db';
import { identityDb } from '../../../../../lib/server/identity-db';
import { responses, resultSnapshots, surveys, surveyPublicKeys, usedSignatures } from '../../../../../../drizzle/answer-schema';
import { invitations, signingGrants, surveySigningKeys } from '../../../../../../drizzle/identity-schema';
import {
	SURVEY_STATUSES,
	updateSurveyStatus,
	type SurveyStatus
} from '../../../../../lib/server/survey-status';

export const GET: RequestHandler = async ({ request, params }) => {
	if (!isAdminRequest(request)) error(401, 'Unauthorized');
	const survey = await getSurveyById(params.id);
	if (!survey) error(404, 'Survey not found');
	return json(survey);
};

export const PATCH: RequestHandler = async ({ request, params }) => {
	if (!isAdminRequest(request)) error(401, 'Unauthorized');
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== 'object' || body === null) error(400, 'Invalid JSON body');
	const { status } = body as { status?: unknown };
	if (typeof status !== 'string' || !(SURVEY_STATUSES as readonly string[]).includes(status)) {
		error(400, `status must be one of: ${SURVEY_STATUSES.join(', ')}`);
	}
	try {
		return json(await updateSurveyStatus(params.id, status as SurveyStatus));
	} catch (caught) {
		const message = caught instanceof Error ? caught.message : '';
		if (message === 'survey not found') error(404, 'Survey not found');
		if (message === 'survey frozen') error(409, 'Survey is frozen and cannot change status');
		throw caught;
	}
};

export const DELETE: RequestHandler = async ({ request, params }) => {
	if (!isAdminRequest(request)) error(401, 'Unauthorized');
	const surveyId = params.id;

	// The survey row goes first and in the same transaction as its data: a concurrent reopen,
	// submission or freeze then finds no survey, so no second snapshot can ever exist.
	const deleted = await answerDb.transaction(async (transaction) => {
		const [row] = await transaction.delete(surveys).where(eq(surveys.id, surveyId)).returning();
		if (!row) return null;
		await transaction.delete(resultSnapshots).where(eq(resultSnapshots.surveyId, surveyId));
		await transaction.delete(usedSignatures).where(eq(usedSignatures.surveyId, surveyId));
		await transaction.delete(responses).where(eq(responses.surveyId, surveyId));
		await transaction.delete(surveyPublicKeys).where(eq(surveyPublicKeys.surveyId, surveyId));
		return row;
	});
	if (!deleted) error(404, 'Survey not found');
	discardPool(surveyId);
	// Deleted answer rows stay in table pages and the WAL until vacuumed, as after a freeze.
	await reclaimDeletedAnswers(surveyId, 'delete');

	await identityDb.delete(signingGrants).where(eq(signingGrants.surveyId, surveyId));
	await identityDb.delete(invitations).where(eq(invitations.surveyId, surveyId));
	await identityDb.delete(surveySigningKeys).where(eq(surveySigningKeys.surveyId, surveyId));
	return json({ deleted: true });
};
