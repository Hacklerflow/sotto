// Exact discrete Laplace sampler after Canonne, Kamath, Steinke (2020),
// "The Discrete Gaussian for Differential Privacy", Algorithms 1 and 2.
// All sampling decisions use integers and crypto randomness only; floating
// point appears solely in noiseInterval90, which is for display.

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

function assertPositiveIntegers(rateNumerator: number, rateDenominator: number): void {
	const valid = [rateNumerator, rateDenominator].every(
		(value) => Number.isInteger(value) && value > 0 && value < 2 ** 32
	);
	if (!valid) throw new Error('rate must be positive integers');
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
		const magnitude = Math.floor(
			(remainder + scaleNumerator * wholeSteps) / scaleDenominator
		);
		const negative = bernoulliRational(1, 2);
		if (negative && magnitude === 0) continue;
		return negative ? -magnitude : magnitude;
	}
}

// Smallest k such that the noise lies within [-k, k] with probability >= 0.9.
export function noiseInterval90(rateNumerator: number, rateDenominator: number): number {
	assertPositiveIntegers(rateNumerator, rateDenominator);
	const decay = Math.exp(-rateNumerator / rateDenominator);
	let bound = 0;
	while (1 - (2 * decay ** (bound + 1)) / (1 + decay) < 0.9) bound += 1;
	return bound;
}
