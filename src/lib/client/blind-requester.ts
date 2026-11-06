import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { base64ToBytes, bytesToBase64 } from '../encoding';

const MESSAGE_LENGTH_BYTES = 32;
const MIN_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const suite = RSABSSA.SHA384.PSS.Deterministic();

export type BlindCredential = { signature: Uint8Array; message: Uint8Array };

export type SubmissionState = 'stored' | 'pooled' | 'unknown';

type PendingSubmission = {
	signature: Uint8Array;
	message: Uint8Array;
	answers: Record<string, unknown>;
};

function credentialKey(surveyId: string): string {
	return `sotto-credential-${surveyId}`;
}

function pendingKey(surveyId: string): string {
	return `sotto-pending-${surveyId}`;
}

// The credential is signed when the survey opens and must survive a page refresh until the answers
// are submitted. It is useless without answers.
function saveCredential(surveyId: string, credential: BlindCredential): void {
	try {
		localStorage.setItem(
			credentialKey(surveyId),
			JSON.stringify({
				signature: bytesToBase64(credential.signature),
				message: bytesToBase64(credential.message)
			})
		);
	} catch {
		// localStorage unavailable; recovery is best effort.
	}
}

export function loadCredential(surveyId: string): BlindCredential | null {
	try {
		const raw = localStorage.getItem(credentialKey(surveyId));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { signature: string; message: string };
		return { signature: base64ToBytes(parsed.signature), message: base64ToBytes(parsed.message) };
	} catch {
		return null;
	}
}

function clearCredential(surveyId: string): void {
	try {
		localStorage.removeItem(credentialKey(surveyId));
	} catch {
		// ignore
	}
}

// Kept from submission until the server reports 'stored', because the server pool lives in memory
// and can be lost on a restart; the answers are then sent again.
function savePending(surveyId: string, pending: PendingSubmission): void {
	try {
		localStorage.setItem(
			pendingKey(surveyId),
			JSON.stringify({
				signature: bytesToBase64(pending.signature),
				message: bytesToBase64(pending.message),
				answers: pending.answers
			})
		);
	} catch {
		// localStorage unavailable; resubmission after a server restart is then not possible.
	}
}

function loadPending(surveyId: string): PendingSubmission | null {
	try {
		const raw = localStorage.getItem(pendingKey(surveyId));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as {
			signature: string;
			message: string;
			answers: Record<string, unknown>;
		};
		return {
			signature: base64ToBytes(parsed.signature),
			message: base64ToBytes(parsed.message),
			answers: parsed.answers
		};
	} catch {
		return null;
	}
}

function clearPending(surveyId: string): void {
	try {
		localStorage.removeItem(pendingKey(surveyId));
	} catch {
		// ignore
	}
}

export function hasPendingSubmission(surveyId: string): boolean {
	return loadPending(surveyId) !== null;
}

// Uniform random integer in [min, max] using the CSPRNG.
function randomBetween(min: number, max: number): number {
	const range = max - min + 1;
	const limit = Math.floor(0x1_0000_0000 / range) * range;
	const buffer = new Uint32Array(1);
	do {
		crypto.getRandomValues(buffer);
	} while (buffer[0] >= limit);
	return min + (buffer[0] % range);
}

async function fetchPublicKey(surveyId: string): Promise<CryptoKey> {
	const response = await fetch(`/api/public-key/${encodeURIComponent(surveyId)}`, {
		// Public data: never send the session cookie, or the server could hand each user a different key.
		credentials: 'omit'
	});
	if (!response.ok) throw new Error('could not load survey public key');
	const { publicKey } = (await response.json()) as { publicKey: string };
	return crypto.subtle.importKey(
		'spki',
		base64ToBytes(publicKey),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
}

export async function requestBlindSignature(surveyId: string): Promise<BlindCredential> {
	const existing = loadCredential(surveyId);
	if (existing) return existing;

	const publicKey = await fetchPublicKey(surveyId);
	const message = crypto.getRandomValues(new Uint8Array(MESSAGE_LENGTH_BYTES));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);

	// This is the only request that carries the session cookie.
	const response = await fetch('/api/blind-sign', {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ surveyId, blindedMessage: bytesToBase64(blindedMsg) })
	});
	if (!response.ok) throw new Error(await response.text());
	const { blindSignature } = (await response.json()) as { blindSignature: string };

	const signature = await suite.finalize(publicKey, message, base64ToBytes(blindSignature), inv);
	const credential = { signature, message };
	saveCredential(surveyId, credential);
	return credential;
}

export async function submitAnonymous(
	surveyId: string,
	signature: Uint8Array,
	message: Uint8Array,
	answers: Record<string, unknown>
): Promise<SubmissionState> {
	savePending(surveyId, { signature, message, answers });
	clearCredential(surveyId);
	// Random delay decorrelates the submission time from the signing request.
	await new Promise((resolve) => setTimeout(resolve, randomBetween(MIN_DELAY_MS, MAX_DELAY_MS)));
	// credentials: 'omit' guarantees no session cookie accompanies the answers.
	const response = await fetch('/api/submit-anonymous', {
		method: 'POST',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			surveyId,
			signature: bytesToBase64(signature),
			message: bytesToBase64(message),
			answers
		})
	});
	if (!response.ok) throw new Error(await response.text());
	const { state } = (await response.json()) as { state: SubmissionState };
	if (state === 'stored') clearPending(surveyId);
	return state;
}

async function fetchSubmissionState(
	surveyId: string,
	signature: Uint8Array
): Promise<SubmissionState> {
	const response = await fetch('/api/submission-status', {
		method: 'POST',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ surveyId, signature: bytesToBase64(signature) })
	});
	if (!response.ok) throw new Error(await response.text());
	return ((await response.json()) as { state: SubmissionState }).state;
}

// Called once when the survey or results page loads: asks whether a pending submission was stored,
// resubmits it if the server lost it, and drops the local copy once it is stored.
export async function resumePendingSubmission(surveyId: string): Promise<void> {
	const pending = loadPending(surveyId);
	if (!pending) return;
	try {
		const state = await fetchSubmissionState(surveyId, pending.signature);
		if (state === 'stored') clearPending(surveyId);
		else if (state === 'unknown') {
			await submitAnonymous(surveyId, pending.signature, pending.message, pending.answers);
		}
	} catch {
		// Offline or survey gone: keep the pending copy and try again on the next visit.
	}
}
