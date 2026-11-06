import { expect, test, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';

vi.mock('../src/lib/server/auth', () => ({
	getSession: async (cookies: Cookies) => {
		const userId = cookies.get('sotto_session');
		return userId ? { userId, email: `${userId}@test.com` } : null;
	}
}));
vi.mock('../src/lib/server/blind-signer', () => ({ blindSign: async () => new Uint8Array(1) }));

import { POST } from '../src/routes/api/blind-sign/+server';

async function callSign(userId: string | null, clientAddress: string) {
	const request = new Request('http://localhost', { method: 'POST', body: '{}' });
	const cookies = { get: () => userId ?? undefined } as unknown as Cookies;
	try {
		return await POST({
			request,
			cookies,
			getClientAddress: () => clientAddress
		} as Parameters<typeof POST>[0]);
	} catch (caught) {
		return caught;
	}
}

async function statusOf(userId: string | null, clientAddress: string): Promise<number> {
	const result = await callSign(userId, clientAddress);
	return (result as { status: number }).status;
}

test('signing limit is per user, not global', async () => {
	// Same client address (as behind a proxy without ADDRESS_HEADER) for both users.
	for (let attempt = 0; attempt < 5; attempt++) {
		expect(await statusOf('user-a', '10.0.0.1')).toBe(400);
		expect(await statusOf('user-b', '10.0.0.1')).toBe(400);
	}
	expect(await statusOf('user-a', '10.0.0.1')).toBe(429);
	expect(await statusOf('user-b', '10.0.0.1')).toBe(429);
	expect(await statusOf('user-c', '10.0.0.1')).toBe(400);
});

test('unauthenticated signing requests get 401 and consume no budget', async () => {
	for (let attempt = 0; attempt < 10; attempt++) {
		expect(await statusOf(null, '10.0.0.2')).toBe(401);
	}
	expect(await statusOf('user-d', '10.0.0.2')).toBe(400);
});
