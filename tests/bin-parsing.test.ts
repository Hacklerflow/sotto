import { expect, test } from 'vitest';
import { parseBinEdges } from '../src/lib/client/bin-parsing';

test('parses semicolon separated edges', () => {
	expect(parseBinEdges('0; 1000; 5000')).toEqual({ edges: [0, 1000, 5000] });
});

test('accepts comma and dot as decimal mark', () => {
	expect(parseBinEdges('0,5; 1,5')).toEqual({ edges: [0.5, 1.5] });
	expect(parseBinEdges('0.5;2')).toEqual({ edges: [0.5, 2] });
});

test('ignores a trailing separator while typing', () => {
	expect(parseBinEdges('1000;')).toEqual({ edges: [1000] });
});

test('reports the unparseable token instead of dropping it', () => {
	expect(parseBinEdges('3x0; 5')).toEqual({ edges: [], invalidToken: '3x0' });
});
