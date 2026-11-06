// Exact discrete Laplace sampler after Canonne, Kamath, Steinke (2020),
// "The Discrete Gaussian for Differential Privacy", Algorithms 1 and 2.
// All sampling decisions use integers and crypto randomness only; the display
// interval noiseInterval90 lives in the shared noise-budget module.

import { assertPositiveIntegers } from '../noise-budget';

const TWO_POW_64 = 1n << 64n;

// Rejection sampling keeps the result exactly uniform. A 64-bit draw lets
// denominators beyond 2^32 (e.g. d * k in bernoulliExpMinus) work as well.
function uniformInteger(upperExclusive: number): number {
	const bound = BigInt(upperExclusive);
	const limit = (TWO_POW_64 / bound) * bound;
	const buffer = new BigUint64Array(1);
	for (;;) {
		crypto.getRandomValues(buffer);
		if (buffer[0] < limit) return Number(buffer[0] % bound);
	}
}

function bernoulliRational(numerator: number, denominator: number): boolean {
	return uniformInteger(denominator) < numerator;
}

// Bernoulli(exp(-numerator / denominator)) for numerator / denominator >= 0.
function bernoulliExpMinus(numerator: number, denominator: number): boolean {
	if (numerator <= denominator) {
		let counter = 1;
		while (bernoulliRational(numerator, denominator * counter)) counter += 1;
		return counter % 2 === 1;
	}
	const wholeParts = Math.floor(numerator / denominator);
	for (let part = 0; part < wholeParts; part += 1) {
		if (!bernoulliExpMinus(1, 1)) return false;
	}
	return bernoulliExpMinus(numerator % denominator, denominator);
}

// floor((U + t·V) / s) from Algorithm 2. With t up to 2^32, t·V can pass 2^53 where doubles lose
// integers, so the arithmetic runs in BigInt; division of non-negative BigInts is floor division.
// Exported for its precision test.
export function laplaceMagnitude(
	remainder: number,
	wholeSteps: number,
	scaleNumerator: number,
	scaleDenominator: number
): bigint {
	return (
		(BigInt(remainder) + BigInt(scaleNumerator) * BigInt(wholeSteps)) / BigInt(scaleDenominator)
	);
}

// P(z) proportional to exp(-|z| * rateNumerator / rateDenominator).
// The paper's scale t / s equals rateDenominator / rateNumerator, hence the
// roles of the two arguments are swapped relative to the paper's (t, s).
export function sampleDiscreteLaplace(rateNumerator: number, rateDenominator: number): number {
	assertPositiveIntegers(rateNumerator, rateDenominator);
	const scaleNumerator = rateDenominator;
	const scaleDenominator = rateNumerator;
	for (;;) {
		const remainder = uniformInteger(scaleNumerator);
		if (!bernoulliExpMinus(remainder, scaleNumerator)) continue;
		let wholeSteps = 0;
		while (bernoulliExpMinus(1, 1)) wholeSteps += 1;
		// Tiny in practice, so converting back to a number is exact.
		const magnitude = Number(
			laplaceMagnitude(remainder, wholeSteps, scaleNumerator, scaleDenominator)
		);
		const negative = bernoulliRational(1, 2);
		if (negative && magnitude === 0) continue;
		return negative ? -magnitude : magnitude;
	}
}
