import { answerDb } from '../src/lib/server/answer-db';
import { responses, surveys } from '../drizzle/answer-schema';
import type { SurveyConfig } from '../src/lib/types/survey';

export const config: SurveyConfig = {
	questions: [
		{ id: 'age', text: 'Age', type: 'number', bins: [0, 25, 50, 75] },
		{ id: 'income', text: 'Income', type: 'number', bins: [0, 25000, 50000, 75000] },
		{ id: 'channel', text: 'Channel', type: 'single-choice', options: ['Gallery', 'Online', 'rare_category'] }
	],
	dimensions: [
		{ xAxis: 'age', yAxis: 'income', chartType: 'scatter' },
		{ xAxis: 'channel', yAxis: 'age', chartType: 'bar' }
	],
	visualizations: [],
	distributions: [],
	// Two views: ε 4 is the largest budget that keeps every view at ± 2 or more.
	epsilon: 4
};

export async function createTestSurvey(surveyConfig: SurveyConfig = config): Promise<string> {
	const [row] = await answerDb
		.insert(surveys)
		.values({ title: 'fixture', config: surveyConfig, status: 'open' })
		.returning({ id: surveys.id });
	return row.id;
}

type Answers = Record<string, number | string>;

export async function insertAnswers(surveyId: string, answers: Answers[]): Promise<void> {
	await answerDb.insert(responses).values(
		answers.map((answer) => ({ surveyId, blindSignature: crypto.randomUUID(), answers: answer }))
	);
}

export function plainAnswers(count: number): Answers[] {
	return Array.from({ length: count }, (_, index) => ({
		age: 20 + (index % 5) * 10,
		income: 30000 + (index % 5) * 10000,
		channel: index % 2 === 0 ? 'Gallery' : 'Online'
	}));
}
