export interface InviteeLine {
	name: string;
	email: string;
}

export type InviteeParseResult =
	| { ok: true; invitees: InviteeLine[] }
	| { ok: false; invalidLines: number[] };

const LINE_PATTERN = /^([^<>]+?)\s*<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>$/;

// One invitee per line as "Name <email>"; blank lines are ignored. Invalid lines are
// reported by their 1-based line number so the admin can fix them.
export function parseInviteeLines(text: string): InviteeParseResult {
	const invitees: InviteeLine[] = [];
	const invalidLines: number[] = [];
	text.split('\n').forEach((rawLine, index) => {
		const line = rawLine.trim();
		if (line.length === 0) return;
		const match = LINE_PATTERN.exec(line);
		if (!match) {
			invalidLines.push(index + 1);
			return;
		}
		invitees.push({ name: match[1].trim(), email: match[2] });
	});
	return invalidLines.length > 0 ? { ok: false, invalidLines } : { ok: true, invitees };
}
