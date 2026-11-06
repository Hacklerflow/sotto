import { and, eq, inArray } from 'drizzle-orm';
import { answerDb } from './answer-db';
import { hashSignature, verifyCredential } from './blind-signer';
import type { AnswerDatabaseExecutor } from './threshold';
import { responses, resultSnapshots, surveys, usedSignatures } from '../../../drizzle/answer-schema';
import { validateAnswers, validateSurveyConfig } from '../types/survey';

export const POOL_FLUSH_SIZE = 3;

// 'closed' is terminal: the survey is closed, frozen or gone, so the client stops retrying.
export type SubmissionState = 'stored' | 'pooled' | 'unknown' | 'closed';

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

async function acceptsAnswers(surveyId: string): Promise<boolean> {
	const [survey] = await answerDb
		.select({ status: surveys.status })
		.from(surveys)
		.where(eq(surveys.id, surveyId));
	if (!survey || survey.status !== 'open') return false;
	const [snapshot] = await answerDb
		.select({ id: resultSnapshots.id })
		.from(resultSnapshots)
		.where(eq(resultSnapshots.surveyId, surveyId));
	return snapshot === undefined;
}

export async function submissionState(
	surveyId: string,
	signatureHash: string
): Promise<SubmissionState> {
	if (!(await acceptsAnswers(surveyId))) return 'closed';
	if (pools.get(surveyId)?.has(signatureHash)) return 'pooled';
	return (await isStored(surveyId, signatureHash)) ? 'stored' : 'unknown';
}

type PoolEntry = [string, PooledSubmission];

type BundleResult = { written: number; settled: PoolEntry[] };

function poolEntries(surveyId: string): PoolEntry[] {
	return [...(pools.get(surveyId)?.entries() ?? [])];
}

function removeFromPool(surveyId: string, bundle: PoolEntry[]): void {
	const pool = pools.get(surveyId);
	if (!pool) return;
	for (const [signatureHash] of bundle) pool.delete(signatureHash);
	if (pool.size === 0) pools.delete(surveyId);
}

type PoolPartition = { fresh: PoolEntry[]; stale: PoolEntry[] };

// Splits the pool into entries not yet in used_signatures (fresh) and entries already stored (stale).
async function partitionPool(
	transaction: AnswerDatabaseExecutor,
	surveyId: string
): Promise<PoolPartition> {
	const bundle = poolEntries(surveyId);
	if (bundle.length === 0) return { fresh: [], stale: [] };
	const existing = await transaction
		.select({ signatureHash: usedSignatures.signatureHash })
		.from(usedSignatures)
		.where(inArray(usedSignatures.signatureHash, bundle.map(([signatureHash]) => signatureHash)));
	const alreadyStored = new Set(existing.map((row) => row.signatureHash));
	return {
		fresh: bundle.filter(([signatureHash]) => !alreadyStored.has(signatureHash)),
		stale: bundle.filter(([signatureHash]) => alreadyStored.has(signatureHash))
	};
}

// The freeze counts the 1–2 answers still waiting in memory and never writes them, so no row and
// no WAL record of a bundle smaller than three ever exists. Read only; the caller discards the
// pool after its commit.
export async function freshPooledAnswers(
	transaction: AnswerDatabaseExecutor,
	surveyId: string
): Promise<Record<string, unknown>[]> {
	const { fresh } = await partitionPool(transaction, surveyId);
	return fresh.map(([, entry]) => entry.answers);
}

// Writes the pool's fresh entries (not yet in used_signatures) in one shuffled bundle, but only if
// there are at least `minimumFresh` of them. Entries found already stored are reported as settled
// so they can leave the pool. Must run under the survey row lock: only then is "fresh" stable
// against concurrent flushes, which is what keeps every bundle at the minimum size.
async function writeFreshBundle(
	transaction: AnswerDatabaseExecutor,
	surveyId: string,
	minimumFresh: number
): Promise<BundleResult> {
	const { fresh, stale } = await partitionPool(transaction, surveyId);
	if (fresh.length < minimumFresh || fresh.length === 0) return { written: 0, settled: stale };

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
	return { written: fresh.length, settled: [...fresh, ...stale] };
}

async function flushInOwnTransaction(
	surveyId: string,
	minimumFresh: number,
	requireOpen: boolean
): Promise<number> {
	const result = await answerDb.transaction(async (transaction) => {
		const [locked] = await transaction
			.select({ status: surveys.status })
			.from(surveys)
			.where(eq(surveys.id, surveyId))
			.for('update');
		if (!locked || (requireOpen && locked.status !== 'open')) {
			return { written: 0, settled: [] } satisfies BundleResult;
		}
		return writeFreshBundle(transaction, surveyId, minimumFresh);
	});
	// Only after the commit: a rollback must keep every answer in the pool.
	removeFromPool(surveyId, result.settled);
	return result.written;
}

// Explicit flush: writes every fresh entry of a survey in one shuffled bundle, any size, without
// checking the survey status. The freeze does not use it (see freshPooledAnswers): a flush of the
// remainder would write a bundle smaller than three.
// With a passed transaction it only writes and leaves the pool untouched, because the caller may
// still roll back; the caller calls discardPool after its own commit.
// Without one it takes the survey row lock itself and cleans the pool after its commit.
export async function flushPool(
	surveyId: string,
	transaction?: AnswerDatabaseExecutor
): Promise<number> {
	if (transaction) return (await writeFreshBundle(transaction, surveyId, 1)).written;
	return flushInOwnTransaction(surveyId, 1, false);
}

// Pools under a share lock on the survey row with the status re-checked. The freeze locks the row
// exclusively, so an entry is either in the pool before the freeze reads it, or this sees 'closed'
// and the answer is refused; it can never land in the pool after the freeze counted it.
// Returns the pool size, or null if the entry was already pooled.
async function poolWhileOpen(
	transaction: AnswerDatabaseExecutor,
	surveyId: string,
	signatureHash: string,
	entry: PooledSubmission
): Promise<number | null> {
	const [locked] = await transaction
		.select({ status: surveys.status })
		.from(surveys)
		.where(eq(surveys.id, surveyId))
		.for('share');
	if (!locked) throw new Error('survey not found');
	if (locked.status !== 'open') throw new Error('survey not open');
	let pool = pools.get(surveyId);
	if (pool?.has(signatureHash)) return null;
	if (!pool) {
		pool = new Map();
		pools.set(surveyId, pool);
	}
	pool.set(signatureHash, entry);
	return pool.size;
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
	const entry = { signature: Buffer.from(signature).toString('base64'), answers: validatedAnswers };
	const poolSize = await answerDb.transaction((transaction) =>
		poolWhileOpen(transaction, surveyId, signatureHash, entry)
	);

	if (poolSize === null || poolSize < POOL_FLUSH_SIZE) return 'pooled';
	// Re-checked under the row lock: writes only a full bundle of fresh entries of an open survey.
	await flushInOwnTransaction(surveyId, POOL_FLUSH_SIZE, true);
	return submissionState(surveyId, signatureHash);
}
