// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { resumePendingSubmission, submitAnonymous } from '../src/lib/client/blind-requester';

const SURVEY_ID = '00000000-0000-4000-8000-000000000001';
const PENDING_KEY = `sotto-pending-${SURVEY_ID}`;
const CREDENTIAL_KEY = `sotto-credential-${SURVEY_ID}`;

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> };

function fakeResponse(status: number, body: unknown): FakeResponse {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body)
	};
}

function stubFetch(...responses: FakeResponse[]) {
	const fetchMock = vi.fn();
	for (const response of responses) fetchMock.mockResolvedValueOnce(response);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

// The random delays run on fake timers.
async function settled<T>(promise: Promise<T>): Promise<T> {
	await vi.runAllTimersAsync();
	return promise;
}

async function submitPooled(): Promise<void> {
	stubFetch(fakeResponse(202, { state: 'pooled' }));
	const state = await settled(
		submitAnonymous(SURVEY_ID, new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), { q1: 'a' })
	);
	expect(state).toBe('pooled');
	expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
	// A credential left over from an earlier tab must go as well once the answer is settled.
	localStorage.setItem(CREDENTIAL_KEY, JSON.stringify({ signature: 'AQID', message: 'BAU=' }));
}

beforeEach(() => {
	localStorage.clear();
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test('pooled, then "closed" after the freeze: local copy and credential are cleared', async () => {
	await submitPooled();
	stubFetch(fakeResponse(200, { state: 'closed' }));
	await settled(resumePendingSubmission(SURVEY_ID));
	expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	expect(localStorage.getItem(CREDENTIAL_KEY)).toBeNull();
});

test('a resubmission refused with 409 clears the local copy', async () => {
	await submitPooled();
	const fetchMock = stubFetch(
		fakeResponse(200, { state: 'unknown' }),
		fakeResponse(409, { message: 'survey not open' })
	);
	await settled(resumePendingSubmission(SURVEY_ID));
	expect(fetchMock).toHaveBeenCalledTimes(2);
	expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	expect(localStorage.getItem(CREDENTIAL_KEY)).toBeNull();
});

test('a resubmission refused with 400 clears the local copy', async () => {
	await submitPooled();
	stubFetch(fakeResponse(200, { state: 'unknown' }), fakeResponse(400, { message: 'answer for q1' }));
	await settled(resumePendingSubmission(SURVEY_ID));
	expect(localStorage.getItem(PENDING_KEY)).toBeNull();
});

test('a server error or a network failure keeps the local copy for the next visit', async () => {
	await submitPooled();
	stubFetch(fakeResponse(200, { state: 'unknown' }), fakeResponse(500, { message: 'down' }));
	await settled(resumePendingSubmission(SURVEY_ID));
	expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
	await settled(resumePendingSubmission(SURVEY_ID));
	expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
});
