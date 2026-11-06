import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isAdminRequest } from '../../../../../../lib/server/auth';
import { AlreadyFrozenError, freezeResults } from '../../../../../../lib/server/aggregator';
import { deleteSigningGrants } from '../../../../../../lib/server/invitations';

// Cleanup must not turn a committed freeze into an error; the log names only the survey.
async function removeSigningGrantsAfterFreeze(surveyId: string): Promise<void> {
	try {
		await deleteSigningGrants(surveyId);
	} catch {
		console.error(`freeze cleanup for survey ${surveyId}: deleting signing grants failed`);
	}
}

export const POST: RequestHandler = async ({ request, params }) => {
	if (!isAdminRequest(request)) error(401, 'Unauthorized');
	let snapshot;
	try {
		snapshot = await freezeResults(params.id);
	} catch (caught) {
		if (caught instanceof AlreadyFrozenError) {
			// Idempotent: a retry completes a grant cleanup that failed after the first freeze.
			await removeSigningGrantsAfterFreeze(params.id);
			return json({ error: 'Survey already frozen' }, { status: 409 });
		}
		if (caught instanceof Error && caught.message === 'survey not found') {
			error(404, 'Survey not found');
		}
		if (caught instanceof Error && caught.message === 'anonymity threshold not met') {
			return json({ error: 'Anonymity threshold not met' }, { status: 409 });
		}
		throw caught;
	}
	await removeSigningGrantsAfterFreeze(params.id);
	return json({ snapshot });
};
