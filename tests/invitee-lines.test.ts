import { expect, test } from 'vitest';
import { parseInviteeLines } from '../src/lib/client/invitee-lines';

test('parses Name <email> lines and skips blank lines', () => {
	expect(parseInviteeLines('Anna Alt <anna@test.com>\n\n Bob  <bob@test.com> ')).toEqual({
		ok: true,
		invitees: [
			{ name: 'Anna Alt', email: 'anna@test.com' },
			{ name: 'Bob', email: 'bob@test.com' }
		]
	});
});

test('reports invalid line numbers', () => {
	expect(parseInviteeLines('Anna <anna@test.com>\nnur@test.com\n<x@test.com>\nOk <ok@test.com>')).toEqual({
		ok: false,
		invalidLines: [2, 3]
	});
});
