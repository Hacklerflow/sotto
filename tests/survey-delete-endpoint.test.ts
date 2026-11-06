import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { createSurvey } from '../src/lib/server/invitations';
import { responses } from '../drizzle/answer-schema';
import { DELETE } from '../src/routes/api/admin/surveys/[id]/+server';
import { config, insertAnswers, plainAnswers } from './aggregation-fixtures';

beforeEach(() => {
	process.env.ADMIN_SECRET = 'delete-test-secret';
});

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

function callDelete(surveyId: string) {
	const request = new Request('http://localhost', {
		method: 'DELETE',
		headers: { authorization: 'Bearer delete-test-secret' }
	});
	return DELETE({ request, params: { id: surveyId } } as Parameters<typeof DELETE>[0]);
}

test('deleting an unfrozen survey vacuums the answer tables and checkpoints', async () => {
	const survey = await createSurvey('Delete', config);
	await insertAnswers(survey.id, plainAnswers(4));
	const execute = vi.spyOn(answerDb, 'execute');
	try {
		const response = await callDelete(survey.id);
		expect(response.status).toBe(200);
		const statements = execute.mock.calls.map(([statement]) => JSON.stringify(statement));
		expect(statements.some((text) => text.includes('VACUUM responses'))).toBe(true);
		expect(statements.some((text) => text.includes('VACUUM used_signatures'))).toBe(true);
		expect(statements.some((text) => text.includes('CHECKPOINT'))).toBe(true);
	} finally {
		execute.mockRestore();
	}
	expect(await answerDb.select().from(responses).where(eq(responses.surveyId, survey.id))).toHaveLength(0);
});

test('a failing cleanup after delete keeps the deletion and logs no content', async () => {
	const survey = await createSurvey('Delete cleanup', config);
	await insertAnswers(survey.id, plainAnswers(4));
	const execute = vi
		.spyOn(answerDb, 'execute')
		.mockRejectedValue(Object.assign(new Error('Gallery 30000'), { code: '42501' }));
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		expect((await callDelete(survey.id)).status).toBe(200);
		const logged = log.mock.calls.flat().map(String).join('\n');
		expect(logged).toContain('42501');
		expect(logged).not.toContain('Gallery');
	} finally {
		execute.mockRestore();
		log.mockRestore();
	}
});
