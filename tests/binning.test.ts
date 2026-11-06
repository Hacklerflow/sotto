import { describe, it, expect } from 'vitest';
import {
	numericValues,
	isNumericQuestion,
	buildLabeler,
	labelsForQuestion,
	type Answers
} from '../src/lib/server/binning';
import type { Question } from '../src/lib/types/survey';

describe('isNumericQuestion', () => {
	it('returns true for number type', () => {
		expect(isNumericQuestion({ id: 'q1', text: 'Age', type: 'number' })).toBe(true);
	});

	it('returns true for range type', () => {
		expect(
			isNumericQuestion({
				id: 'q1',
				text: 'Score',
				type: 'range',
				range: { min: 1, max: 10 }
			})
		).toBe(true);
	});

	it('returns false for single-choice', () => {
		expect(
			isNumericQuestion({
				id: 'q1',
				text: 'Color',
				type: 'single-choice',
				options: ['Red', 'Blue']
			})
		).toBe(false);
	});
});

describe('numericValues', () => {
	it('extracts numeric values from responses', () => {
		const responses: Answers[] = [{ q1: 5 }, { q1: 10 }, { q1: 'skip' }, { q1: 15 }];
		expect(numericValues(responses, 'q1')).toEqual([5, 10, 15]);
	});

	it('filters out NaN and Infinity', () => {
		const responses: Answers[] = [{ q1: NaN }, { q1: Infinity }, { q1: 3 }];
		expect(numericValues(responses, 'q1')).toEqual([3]);
	});

	it('returns empty array when question is missing', () => {
		const responses: Answers[] = [{ q2: 5 }];
		expect(numericValues(responses, 'q1')).toEqual([]);
	});
});

describe('buildLabeler', () => {
	const numericQuestion: Question = {
		id: 'q1',
		text: 'Score',
		type: 'number',
		bins: [0, 1000, 5000]
	};
	const choiceQuestion: Question = {
		id: 'q2',
		text: 'Team',
		type: 'single-choice',
		options: ['A', 'B', 'C']
	};

	it('puts a value on an edge into the class starting there', () => {
		const labeler = buildLabeler(numericQuestion);
		expect(labeler({ q1: 1000 })).toEqual(['1k–5k']);
		expect(labeler({ q1: 5000 })).toEqual(['ab 5k']);
		expect(labeler({ q1: -1 })).toEqual(['unter 0']);
		expect(labeler({ q1: 0 })).toEqual(['0–1k']);
	});

	it('returns null for missing numeric answer', () => {
		const labeler = buildLabeler(numericQuestion);
		expect(labeler({ q2: 'irrelevant' })).toBeNull();
	});

	it('labels single-choice answers as-is', () => {
		const labeler = buildLabeler(choiceQuestion);
		expect(labeler({ q2: 'A' })).toEqual(['A']);
	});

	it('labels array answers', () => {
		const multiQuestion: Question = {
			id: 'q3',
			text: 'Tags',
			type: 'multi-choice',
			options: ['X', 'Y']
		} as Question;
		const labeler = buildLabeler(multiQuestion);
		expect(labeler({ q3: ['X'] })).toEqual(['X']);
	});

	it('returns null for empty array answer', () => {
		const multiQuestion: Question = {
			id: 'q3',
			text: 'Tags',
			type: 'multi-choice',
			options: ['X', 'Y']
		} as Question;
		const labeler = buildLabeler(multiQuestion);
		expect(labeler({ q3: [] })).toBeNull();
	});
});

describe('labelsForQuestion', () => {
	it('lists class labels with outside classes for number questions', () => {
		expect(
			labelsForQuestion({
				id: 'q',
				text: 'x',
				type: 'number',
				bins: [0, 1000, 5000]
			})
		).toEqual(['unter 0', '0–1k', '1k–5k', 'ab 5k']);
	});

	it('splits a range without bins into four equal classes', () => {
		expect(
			labelsForQuestion({
				id: 'q',
				text: 'x',
				type: 'range',
				range: { min: 0, max: 100 }
			})
		).toEqual(['0–25', '25–50', '50–75', '75–100']);
	});

	it('lists options for choice questions', () => {
		expect(
			labelsForQuestion({
				id: 'q',
				text: 'x',
				type: 'single-choice',
				options: ['A', 'B']
			})
		).toEqual(['A', 'B']);
	});
});
