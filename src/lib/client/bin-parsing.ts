export type BinParseResult = { edges: number[]; invalidToken?: string; thousandsSeparator?: boolean };

const NUMBER_PATTERN = /^-?\d+([.,]\d+)?$/;
// "1.000" in German means one thousand, not 1; refusing it beats a silently wrong edge.
const THOUSANDS_GROUPS_PATTERN = /^-?\d{1,3}(\.\d{3})+$/;

// Edges are separated by ";" so the comma stays free as German decimal mark ("0,5").
export function parseBinEdges(text: string): BinParseResult {
	const edges: number[] = [];
	for (const rawToken of text.split(';')) {
		const token = rawToken.replace(/\s+/g, '');
		// A trailing ";" while typing leaves an empty token.
		if (token === '') continue;
		if (THOUSANDS_GROUPS_PATTERN.test(token)) {
			return { edges: [], invalidToken: token, thousandsSeparator: true };
		}
		if (!NUMBER_PATTERN.test(token)) return { edges: [], invalidToken: token };
		edges.push(Number(token.replace(',', '.')));
	}
	return { edges };
}
