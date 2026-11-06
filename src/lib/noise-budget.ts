import type { Question } from './types/survey';

// Shared by the aggregator (noise per view), the config validation (minimum noise gate) and the
// builder (± preview), so it must stay free of server-only imports. Floating point appears only in
// noiseInterval90, which serves display and the gate; the sampler itself stays integer-only.

// The product owner's floor: every published view must carry at least ± 2 (90 % interval).
export const MINIMUM_PLUS_MINUS = 2;

export function assertPositiveIntegers(rateNumerator: number, rateDenominator: number): void {
	const valid = [rateNumerator, rateDenominator].every(
		(value) => Number.isInteger(value) && value > 0 && value < 2 ** 32
	);
	if (!valid) throw new Error('rate must be positive integers');
}

// Smallest k such that the noise lies within [-k, k] with probability >= 0.9.
export function noiseInterval90(rateNumerator: number, rateDenominator: number): number {
	assertPositiveIntegers(rateNumerator, rateDenominator);
	const decay = Math.exp(-rateNumerator / rateDenominator);
	let bound = 0;
	while (1 - (2 * decay ** (bound + 1)) / (1 + decay) < 0.9) bound += 1;
	return bound;
}

// How many labels one person can contribute per question: a multi-choice answer may tick every option.
export function viewSensitivity(question: Question): number {
	return question.type === 'multi-choice' ? (question.options?.length ?? 1) : 1;
}

// Changing one answer moves at most two cells per label the person contributes.
export function distributionSensitivity(question: Question): number {
	return 2 * viewSensitivity(question);
}

export function crossTabSensitivity(xQuestion: Question, yQuestion: Question): number {
	return 2 * viewSensitivity(xQuestion) * viewSensitivity(yQuestion);
}

// The budget epsilon is split evenly over all published views. A statistic with sensitivity Δ
// then needs noise with rate (epsilon / views) / Δ = 2·epsilon / (2·views·Δ); epsilon is a
// multiple of 0.5, so 2·epsilon keeps the rate an integer fraction for the exact sampler.
export function noiseRateNumerator(epsilon: number): number {
	return 2 * epsilon;
}

export function noiseRateDenominator(viewCount: number, sensitivity: number): number {
	return 2 * viewCount * sensitivity;
}

export function plusMinusFor(epsilon: number, viewCount: number, sensitivity: number): number {
	return noiseInterval90(noiseRateNumerator(epsilon), noiseRateDenominator(viewCount, sensitivity));
}
