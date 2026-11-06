import { eq } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { resultSnapshots, surveys } from '../../../drizzle/answer-schema';

export const SURVEY_STATUSES = ['open', 'closed'] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];

// A frozen survey is final: reopening it would admit late answers, and any later view of the
// data could be diffed against the snapshot to recover them one by one.
export async function updateSurveyStatus(surveyId: string, status: SurveyStatus) {
	return answerDb.transaction(async (transaction) => {
		const [updated] = await transaction
			.update(surveys)
			.set({ status })
			.where(eq(surveys.id, surveyId))
			.returning();
		if (!updated) throw new Error('survey not found');
		if (updated.thresholdMet) throw new Error('survey frozen');
		const [snapshot] = await transaction
			.select({ id: resultSnapshots.id })
			.from(resultSnapshots)
			.where(eq(resultSnapshots.surveyId, surveyId));
		if (snapshot) throw new Error('survey frozen');
		return updated;
	});
}
