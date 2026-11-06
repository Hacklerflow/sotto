import { afterAll, expect, test } from 'vitest';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { freezeResults } from '../src/lib/server/aggregator';
import { updateSurveyStatus } from '../src/lib/server/survey-status';
import { createTestSurvey, insertAnswers, plainAnswers } from './aggregation-fixtures';

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

test('a frozen survey can never change status again', async () => {
	const surveyId = await createTestSurvey();
	await insertAnswers(surveyId, plainAnswers(30));
	await freezeResults(surveyId);
	await expect(updateSurveyStatus(surveyId, 'open')).rejects.toThrow('survey frozen');
	await expect(updateSurveyStatus(surveyId, 'closed')).rejects.toThrow('survey frozen');
});

test('an unfrozen survey can still be closed and reopened', async () => {
	const surveyId = await createTestSurvey();
	expect((await updateSurveyStatus(surveyId, 'closed')).status).toBe('closed');
	expect((await updateSurveyStatus(surveyId, 'open')).status).toBe('open');
});

test('duplicate multi-choice values count once', async () => {
	const { validateAnswers } = await import('../src/lib/types/survey');
	const validated = validateAnswers(
		{ tags: ['A', 'A', 'B'] },
		{
			questions: [{ id: 'tags', text: 'Tags', type: 'multi-choice', options: ['A', 'B'] }],
			dimensions: [],
			visualizations: [],
			distributions: ['tags'],
			epsilon: 6
		}
	);
	expect(validated.tags).toEqual(['A', 'B']);
});
