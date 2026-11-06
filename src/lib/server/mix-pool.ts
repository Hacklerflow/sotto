import { and, eq, inArray } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { hashSignature, verifyCredential } from './blind-signer';
import type { AnswerDatabaseExecutor } from './threshold';
import { responses, surveys, usedSignatures } from '../../../drizzle/answer-schema';
import { validateAnswers, validateSurveyConfig } from '../types/survey';

export const POOL_FLUSH_SIZE = 3;

export type SubmissionState = 'stored' | 'pooled' | 'unknown';

type PooledSubmission = { signature: string; answers: Record<string, unknown> };

// Open answers per survey, keyed by signature hash. Memory only on purpose: nothing is written
// to the database until a whole bundle is, so the database log holds no per-answer timestamps.
// A restart loses the pool; clients notice via the status endpoint and resubmit.
const pools = new Map<string, Map<string, PooledSubmission>>();

export function clearPoolForTests(): void {
	pools.clear();
}

export function discardPool(surveyId: string): void {
	pools.delete(surveyId);
}

// Fisher-Yates with the CSPRNG; rejection sampling avoids modulo bias.
function shuffle<T>(items: T[]): T[] {
	const result = [...items];
	const buffer = new Uint32Array(1);
	for (let index = result.length - 1; index > 0; index--) {
		const range = index + 1;
		const limit = Math.floor(0x1_0000_0000 / range) * range;
		do {
			crypto.getRandomValues(buffer);
		} while (buffer[0] >= limit);
		const swapIndex = buffer[0] % range;
		[result[index], result[swapIndex]] = [result[swapIndex], result[index]];
	}
	return result;
}

async function isStored(surveyId: string, signatureHash: string): Promise<boolean> {
	const [row] = await answerDb
		.select({ signatureHash: usedSignatures.signatureHash })
		.from(usedSignatures)
		.where(and(eq(usedSignatures.surveyId, surveyId), eq(usedSignatures.signatureHash, signatureHash)));
	return row !== undefined;
}

export async function submissionState(
	surveyId: string,
	signatureHash: string
): Promise<SubmissionState> {
	if (pools.get(surveyId)?.has(signatureHash)) return 'pooled';
	return (await isStored(surveyId, signatureHash)) ? 'stored' : 'unknown';
}

async function writeBundle(
	transaction: AnswerDatabaseExecutor,
	surveyId: string,
	bundle: [string, PooledSubmission][]
): Promise<number> {
	// A concurrent flush may already have written some of these; the row lock makes this check safe.
	const existing = await transaction
		.select({ signatureHash: usedSignatures.signatureHash })
		.from(usedSignatures)
		.where(inArray(usedSignatures.signatureHash, bundle.map(([signatureHash]) => signatureHash)));
	const alreadyStored = new Set(existing.map((row) => row.signatureHash));
	const fresh = bundle.filter(([signatureHash]) => !alreadyStored.has(signatureHash));
	if (fresh.length === 0) return 0;

	await transaction.insert(responses).values(
		shuffle(fresh).map(([, entry]) => ({
			surveyId,
			blindSignature: entry.signature,
			answers: entry.answers
		}))
	);
	await transaction
		.insert(usedSignatures)
		.values(shuffle(fresh).map(([signatureHash]) => ({ surveyId, signatureHash })));
	return fresh.length;
}

function removeFromPool(surveyId: string, bundle: [string, PooledSubmission][]): void {
	const pool = pools.get(surveyId);
	if (!pool) return;
	for (const [signatureHash] of bundle) pool.delete(signatureHash);
	if (pool.size === 0) pools.delete(surveyId);
}

// Writes all open answers of a survey in one shuffled bundle. Never checks the survey status:
// a freeze flushes after closing. Without a passed transaction it locks the survey row itself.
export async function flushPool(
	surveyId: string,
	transaction?: AnswerDatabaseExecutor
): Promise<number> {
	const pool = pools.get(surveyId);
	if (!pool || pool.size === 0) return 0;
	const bundle = [...pool.entries()];

	let written: number;
	if (transaction) {
		written = await writeBundle(transaction, surveyId, bundle);
	} else {
		written = await answerDb.transaction(async (ownTransaction) => {
			const [locked] = await ownTransaction
				.select({ id: surveys.id })
				.from(surveys)
				.where(eq(surveys.id, surveyId))
				.for('update');
			if (!locked) return 0;
			return writeBundle(ownTransaction, surveyId, bundle);
		});
	}
	removeFromPool(surveyId, bundle);
	return written;
}

// Checks, validates and pools one answer; the write happens once enough answers are waiting.
export async function acceptSubmission(
	surveyId: string,
	signature: Uint8Array,
	message: Uint8Array,
	answers: Record<string, unknown>
): Promise<SubmissionState> {
	const [survey] = await answerDb
		.select({ status: surveys.status, config: surveys.config })
		.from(surveys)
		.where(eq(surveys.id, surveyId));
	if (!survey) throw new Error('survey not found');
	if (survey.status !== 'open') throw new Error('survey not open');

	const validatedAnswers = validateAnswers(answers, validateSurveyConfig(survey.config));
	const signatureHash = hashSignature(signature);
	await verifyCredential(surveyId, signature, message);

	if (await isStored(surveyId, signatureHash)) throw new Error('signature already used');
	let pool = pools.get(surveyId);
	if (pool?.has(signatureHash)) return 'pooled';
	if (!pool) {
		pool = new Map();
		pools.set(surveyId, pool);
	}
	pool.set(signatureHash, {
		signature: Buffer.from(signature).toString('base64'),
		answers: validatedAnswers
	});

	if (pool.size < POOL_FLUSH_SIZE) return 'pooled';
	await flushPool(surveyId);
	return 'stored';
}
