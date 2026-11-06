import type { Question } from '../types/survey';

export type AnswerValue = number | string | string[];
export type Answers = Record<string, AnswerValue>;

export function isNumericQuestion(question: Question): boolean {
	return question.type === 'number' || question.type === 'range';
}

function formatNumber(value: number): string {
	const rounded = Math.round(value * 100) / 100;
	if (Math.abs(rounded) >= 1_000_000) return `${+(rounded / 1_000_000).toFixed(1)}M`;
	if (Math.abs(rounded) >= 10_000) return `${+(rounded / 1_000).toFixed(1)}k`;
	if (Math.abs(rounded) >= 1_000) return `${+(rounded / 1_000).toFixed(1)}k`;
	if (Number.isInteger(rounded)) return String(rounded);
	return String(rounded);
}

const RANGE_CLASS_COUNT = 4;

// Number questions use the creator's edges; a range without bins is split into equal classes.
function classEdges(question: Question): number[] {
	if (question.type === 'number') return question.bins ?? [];
	if (question.bins) return question.bins;
	const { min, max } = question.range ?? { min: 0, max: 0 };
	return Array.from(
		{ length: RANGE_CLASS_COUNT + 1 },
		(_, index) => min + ((max - min) * index) / RANGE_CLASS_COUNT
	);
}

function edgeLabels(edges: number[], outside: boolean): string[] {
	const inner = edges
		.slice(0, -1)
		.map((edge, index) => `${formatNumber(edge)}–${formatNumber(edges[index + 1])}`);
	if (!outside || edges.length === 0) return inner;
	return [
		`unter ${formatNumber(edges[0])}`,
		...inner,
		`ab ${formatNumber(edges[edges.length - 1])}`
	];
}

// Every label a question can produce, in fixed order. Outside classes only exist for creator-defined
// edges; a range without bins is bounded by its min/max already.
export function labelsForQuestion(question: Question): string[] {
	if (!isNumericQuestion(question)) return question.options ?? [];
	const outside = question.type === 'number' || Boolean(question.bins);
	return edgeLabels(classEdges(question), outside);
}

export function numericValues(responses: Answers[], questionId: string): number[] {
	return responses
		.map((answers) => answers[questionId])
		.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

// Class index for a value: edges are lower-inclusive, so a value on an edge starts the next class.
function classLabel(edges: number[], labels: string[], value: number, outside: boolean): string {
	let index = edges.findIndex((edge) => value < edge);
	if (index === -1) index = edges.length;
	// With outside classes label 0 is "unter", otherwise the first/last class absorbs the extremes.
	if (outside) return labels[index];
	return labels[Math.min(Math.max(index - 1, 0), labels.length - 1)];
}

// Maps each question to a function turning a raw answer into its anonymized group label(s).
export function buildLabeler(question: Question): (answers: Answers) => string[] | null {
	if (isNumericQuestion(question)) {
		const edges = classEdges(question);
		const labels = labelsForQuestion(question);
		const outside = question.type === 'number' || Boolean(question.bins);
		return (answers) => {
			const value = answers[question.id];
			return typeof value === 'number' && Number.isFinite(value)
				? [classLabel(edges, labels, value, outside)]
				: null;
		};
	}
	return (answers) => {
		const value = answers[question.id];
		if (typeof value === 'string') return [value];
		if (Array.isArray(value)) return value.length > 0 ? value.map(String) : null;
		return null;
	};
}
