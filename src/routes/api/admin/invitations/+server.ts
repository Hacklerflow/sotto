import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isAdminRequest } from '../../../../lib/server/auth';
import { createInvitations, type Invitee } from '../../../../lib/server/invitations';
import { getGroupMembers } from '../../../../lib/server/groups';

function isInvitee(value: unknown): value is Invitee {
	if (typeof value !== 'object' || value === null) return false;
	const { email, name } = value as { email?: unknown; name?: unknown };
	return typeof email === 'string' && typeof name === 'string';
}

export const POST: RequestHandler = async ({ request }) => {
	if (!isAdminRequest(request)) error(401, 'Unauthorized');
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== 'object' || body === null) error(400, 'Invalid JSON body');
	const { surveyId, groupId, invitees } = body as {
		surveyId?: unknown;
		groupId?: unknown;
		invitees?: unknown;
	};
	if (typeof surveyId !== 'string') error(400, 'surveyId is required');

	let resolvedInvitees: Invitee[];
	if (typeof groupId === 'string') {
		const members = await getGroupMembers(groupId);
		if (members.length === 0) error(400, 'Group has no members');
		resolvedInvitees = members.map(({ email, name }) => ({ email, name }));
	} else if (Array.isArray(invitees) && invitees.every(isInvitee)) {
		resolvedInvitees = invitees.map(({ email, name }) => ({ email, name }));
	} else {
		error(400, 'Either groupId or invitees[] ({ email, name }) is required');
	}

	try {
		const created = await createInvitations(surveyId, resolvedInvitees);
		return json(
			created.map(({ email, token }) => ({ email, token })),
			{ status: 201 }
		);
	} catch (cause) {
		if (cause instanceof Error && cause.message === 'survey not found')
			error(404, 'Survey not found');
		if (cause instanceof Error && cause.message === 'invitations locked')
			error(409, 'Invitations are locked');
		if (cause instanceof Error && cause.message === 'invitee name required')
			error(400, 'Every invitee needs a name');
		throw cause;
	}
};
