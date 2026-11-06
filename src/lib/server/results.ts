import { desc, eq } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { resultSnapshots, surveys } from '../../../drizzle/answer-schema';
import { validateSurveyConfig, type SurveyConfig } from '../types/survey';
import type { AggregatedData } from './aggregator';
import { checkThreshold, MINIMUM_RESPONSES } from './threshold';

export const LEGACY_RESULTS_NOTE =
	'Diese Umfrage stammt aus einer älteren Version und wird nicht mehr angezeigt.';

export type SurveyResults =
	| { state: 'not-found' }
	| {
			state: 'waiting';
			title: string;
			responseCount: number;
			requiredCount: number;
			// Set instead of progress when results exist but must not be shown.
			note?: string;
	  }
	| {
			state: 'ready';
			title: string;
			config: SurveyConfig;
			frozenAt: string;
			aggregatedData: AggregatedData;
	  };

function isNoisedSnapshot(data: unknown): boolean {
	return typeof data === 'object' && data !== null && 'epsilon' in data && typeof data.epsilon === 'number';
}

export async function loadSurveyResults(surveyId: string): Promise<SurveyResults> {
	const [survey] = await answerDb.select().from(surveys).where(eq(surveys.id, surveyId));
	if (!survey) return { state: 'not-found' };

	const [snapshot] = await answerDb
		.select()
		.from(resultSnapshots)
		.where(eq(resultSnapshots.surveyId, surveyId))
		.orderBy(desc(resultSnapshots.frozenAt))
		.limit(1);
	// A v1 snapshot holds exact, un-noised counts and carries no epsilon; it is never published.
	// Its config predates v1 validation as well, so nothing else is read.
	if (snapshot && !isNoisedSnapshot(snapshot.data)) {
		return {
			state: 'waiting',
			title: survey.title,
			responseCount: 0,
			requiredCount: MINIMUM_RESPONSES,
			note: LEGACY_RESULTS_NOTE
		};
	}
	if (survey.status === 'closed' && snapshot) {
		return {
			state: 'ready',
			title: survey.title,
			config: validateSurveyConfig(survey.config),
			frozenAt: snapshot.frozenAt.toISOString(),
			aggregatedData: snapshot.data as AggregatedData
		};
	}

	const threshold = await checkThreshold(surveyId);
	return {
		state: 'waiting',
		title: survey.title,
		responseCount: threshold.responseCount,
		requiredCount: threshold.requiredCount
	};
}
