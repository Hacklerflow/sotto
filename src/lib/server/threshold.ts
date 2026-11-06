import { eq } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { responses, surveys } from '../../../drizzle/answer-schema';
import { validateSurveyConfig } from '../types/survey';
import type { Answers } from './binning';

export const MINIMUM_RESPONSES = 10;

export type ThresholdResult = {
	met: boolean;
	responseCount: number;
	requiredCount: number;
};

export type AnswerDatabaseExecutor =
	typeof answerDb | Parameters<Parameters<typeof answerDb.transaction>[0]>[0];

export async function loadSurveyForAggregation(
	surveyId: string,
	executor: AnswerDatabaseExecutor = answerDb
) {
	const [survey] = await executor.select().from(surveys).where(eq(surveys.id, surveyId));
	if (!survey) throw new Error('survey not found');
	const rows = await executor
		.select({ answers: responses.answers })
		.from(responses)
		.where(eq(responses.surveyId, surveyId));
	return {
		config: validateSurveyConfig(survey.config),
		answers: rows.map((row) => row.answers as Answers)
	};
}

export async function checkThreshold(surveyId: string): Promise<ThresholdResult> {
	const { answers } = await loadSurveyForAggregation(surveyId);
	return {
		met: answers.length >= MINIMUM_RESPONSES,
		responseCount: answers.length,
		requiredCount: MINIMUM_RESPONSES
	};
}
