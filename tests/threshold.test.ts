import { afterAll, beforeEach, expect, test } from 'vitest';
import { answerDb } from '../src/lib/server/answer-db';
import { checkThreshold } from '../src/lib/server/threshold';
import { createTestSurvey, insertAnswers, plainAnswers } from './aggregation-fixtures';

let surveyId: string;

beforeEach(async () => {
	surveyId = await createTestSurvey();
});

afterAll(async () => {
	await answerDb.$client.end();
});

test('threshold not met with fewer than 10 responses', async () => {
	await insertAnswers(surveyId, plainAnswers(8));
	const result = await checkThreshold(surveyId);
	expect(result.met).toBe(false);
	expect(result.responseCount).toBe(8);
	expect(result.requiredCount).toBeGreaterThanOrEqual(10);
});

test('threshold met with sufficient responses', async () => {
	await insertAnswers(surveyId, plainAnswers(30));
	const result = await checkThreshold(surveyId);
	expect(result).toEqual({ met: true, responseCount: 30, requiredCount: 10 });
});
