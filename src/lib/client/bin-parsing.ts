export type BinParseResult = { edges: number[]; invalidToken?: string };

const NUMBER_PATTERN = /^-?\d+([.,]\d+)?$/;

// Edges are separated by ";" so the comma stays free as German decimal mark ("0,5").
export function parseBinEdges(text: string): BinParseResult {
	const edges: number[] = [];
	for (const rawToken of text.split(';')) {
		const token = rawToken.replace(/\s+/g, '');
		// A trailing ";" while typing leaves an empty token.
		if (token === '') continue;
		if (!NUMBER_PATTERN.test(token)) return { edges: [], invalidToken: token };
		edges.push(Number(token.replace(',', '.')));
	}
	return { edges };
}
