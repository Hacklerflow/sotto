import { expect, test } from 'vitest';
import { noiseInterval90 } from '../src/lib/noise-budget';
import { laplaceMagnitude, sampleDiscreteLaplace } from '../src/lib/server/differential-privacy';

const SAMPLE_COUNT = 20_000;

function drawSamples(rateNumerator: number, rateDenominator: number): number[] {
	return Array.from({ length: SAMPLE_COUNT }, () =>
		sampleDiscreteLaplace(rateNumerator, rateDenominator)
	);
}

function mean(values: number[]): number {
	return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function meanAbsolute(values: number[]): number {
	return mean(values.map(Math.abs));
}

test('samples are integers and symmetric', () => {
	const samples = drawSamples(1, 1);
	expect(samples.every(Number.isInteger)).toBe(true);
	expect(Math.abs(mean(samples))).toBeLessThanOrEqual(0.05);
});

test('zero has the expected probability', () => {
	const samples = drawSamples(1, 1);
	const zeroShare = samples.filter((value) => value === 0).length / samples.length;
	expect(zeroShare).toBeGreaterThanOrEqual(0.442);
	expect(zeroShare).toBeLessThanOrEqual(0.482);
});

test('larger rate means less noise', () => {
	expect(meanAbsolute(drawSamples(4, 1))).toBeLessThan(meanAbsolute(drawSamples(1, 4)));
});

test('noiseInterval90 matches the spec table', () => {
	expect(noiseInterval90(12, 20)).toBe(4);
	expect(noiseInterval90(12, 12)).toBe(2);
	expect(noiseInterval90(8, 12)).toBe(3);
	expect(noiseInterval90(16, 20)).toBe(3);
});

test('rejects non-integer arguments', () => {
	expect(() => sampleDiscreteLaplace(1.5, 2)).toThrow('rate must be positive integers');
});

test('magnitude stays exact beyond 2^53', () => {
	// t = 320000000, s = 4, V = 112589991, U = 4: (4 + t·V) / 4 = 9007199280000001 exceeds 2^53.
	expect(laplaceMagnitude(4, 112589991, 320000000, 4)).toBe(9007199280000001n);
});
