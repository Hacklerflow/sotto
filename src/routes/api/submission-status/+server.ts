import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hashSignature } from '../../../lib/server/blind-signer';
import { submissionState } from '../../../lib/server/mix-pool';
import { base64ToBytes } from '../../../lib/encoding';
import { checkRateLimit } from '../../../lib/server/rate-limit';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Anonymous like the submit endpoint: no cookies, only the signature. POST keeps it out of URLs.
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const rate = checkRateLimit(`submission-status:${getClientAddress()}`, 30);
	if (!rate.allowed) {
		return json({ error: 'Too many requests' }, {
			status: 429,
			headers: { 'Retry-After': String(Math.ceil(rate.retryAfterMs / 1000)) }
		});
	}
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== 'object' || body === null) error(400, 'Invalid JSON body');
	const { surveyId, signature } = body as { surveyId?: unknown; signature?: unknown };
	if (typeof surveyId !== 'string' || !UUID_PATTERN.test(surveyId)) error(400, 'invalid surveyId');
	if (typeof signature !== 'string') error(400, 'signature is required');
	let signatureBytes: Uint8Array;
	try {
		signatureBytes = base64ToBytes(signature);
	} catch {
		error(400, 'signature must be base64');
	}
	return json({ state: await submissionState(surveyId, hashSignature(signatureBytes)) });
};
