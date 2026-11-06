import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { RSABSSA } from '@cloudflare/blindrsa-ts';
import { answerDb } from '../src/lib/server/answer-db';
import { identityDb } from '../src/lib/server/identity-db';
import { blindSign, getSurveyPublicKey } from '../src/lib/server/blind-signer';
import { createInvitations, createSurvey, redeemInvitation } from '../src/lib/server/invitations';
import { acceptSubmission, clearPoolForTests } from '../src/lib/server/mix-pool';
import { freezeResults, type ResultSnapshot } from '../src/lib/server/aggregator';
import { config, insertAnswers, plainAnswers } from './aggregation-fixtures';

// Lets a test pause a submission right after its signature check, i.e. after it has read the
// survey status but before it pools the answer.
const pause = vi.hoisted(() => ({
	hold: null as Promise<void> | null,
	onReached: null as (() => void) | null
}));

vi.mock('../src/lib/server/blind-signer', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/blind-signer')>();
	return {
		...actual,
		verifyCredential: async (...parameters: Parameters<typeof actual.verifyCredential>) => {
			const result = await actual.verifyCredential(...parameters);
			pause.onReached?.();
			if (pause.hold) await pause.hold;
			return result;
		}
	};
});

const suite = RSABSSA.SHA384.PSS.Deterministic();

beforeEach(() => {
	clearPoolForTests();
	pause.hold = null;
	pause.onReached = null;
});

afterAll(async () => {
	await identityDb.$client.end();
	await answerDb.$client.end();
});

async function surveyWithTenAnswersAndOneCredential() {
	const survey = await createSurvey('Race', config);
	await insertAnswers(survey.id, plainAnswers(10));
	const [invitation] = await createInvitations(survey.id, [
		{ email: `race-${crypto.randomUUID()}@test.com`, name: 'Race' }
	]);
	const { userId } = await redeemInvitation(invitation.token);
	const publicKey = await crypto.subtle.importKey(
		'spki',
		new Uint8Array(Buffer.from((await getSurveyPublicKey(survey.id)) as string, 'base64')),
		{ name: 'RSA-PSS', hash: 'SHA-384' },
		true,
		['verify']
	);
	const message = crypto.getRandomValues(new Uint8Array(32));
	const { blindedMsg, inv } = await suite.blind(publicKey, message);
	const blindSignature = await blindSign(blindedMsg, survey.id, userId);
	const signature = await suite.finalize(publicKey, message, blindSignature, inv);
	return { surveyId: survey.id, signature, message };
}

type Outcome = { state: string } | { error: string };

function submitOutcome(surveyId: string, signature: Uint8Array, message: Uint8Array): Promise<Outcome> {
	return acceptSubmission(surveyId, signature, message, { channel: 'Online' }).then(
		(state) => ({ state }),
		(error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })
	);
}

// An accepted answer must be in the snapshot; otherwise the submission must have been refused.
function expectNeverLost(outcome: Outcome, snapshot: ResultSnapshot): void {
	if ('state' in outcome) {
		expect(snapshot.aggregatedData.responseCount).toBe(11);
	} else {
		expect(outcome.error).toBe('survey not open');
		expect(snapshot.aggregatedData.responseCount).toBe(10);
	}
}

test('a submission that read "open" before a freeze is refused, not pooled and lost', async () => {
	const { surveyId, signature, message } = await surveyWithTenAnswersAndOneCredential();
	let release = () => {};
	pause.hold = new Promise<void>((resolve) => (release = resolve));
	const reached = new Promise<void>((resolve) => (pause.onReached = resolve));
	const submission = submitOutcome(surveyId, signature, message);
	await reached;
	const snapshot = await freezeResults(surveyId);
	release();
	const outcome = await submission;
	expect(outcome).toEqual({ error: 'survey not open' });
	expectNeverLost(outcome, snapshot);
});

test('concurrent submit and freeze never lose an accepted answer', async () => {
	for (let attempt = 0; attempt < 3; attempt++) {
		const { surveyId, signature, message } = await surveyWithTenAnswersAndOneCredential();
		const [outcome, snapshot] = await Promise.all([
			submitOutcome(surveyId, signature, message),
			freezeResults(surveyId)
		]);
		expectNeverLost(outcome, snapshot);
	}
});
