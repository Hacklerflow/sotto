// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import SurveyBuilder from '../src/lib/components/SurveyBuilder.svelte';
import { assertCreationPolicy, countViews, validateSurveyConfig, type Question } from '../src/lib/types/survey';

const valid: Record<string, unknown> & { questions: Question[] } = {
	questions: [
		{ id: 'q1', text: 'Age', type: 'number', bins: [0, 30, 60] },
		{ id: 'q2', text: 'Income', type: 'range', range: { min: 0, max: 10 } },
		{ id: 'q3', text: 'Pick', type: 'single-choice', options: ['a', 'b'] }
	],
	dimensions: [{ xAxis: 'q1', yAxis: 'q3', sizeAxis: 'q2', chartType: 'bubble' }],
	visualizations: [{ dimensionIndex: 0 }],
	distributions: ['q3'],
	epsilon: 6
};

test('accepts a valid config', () => {
	expect(() => validateSurveyConfig(valid)).not.toThrow();
});

test('survey config rejects questions without type', () => {
	expect(() => validateSurveyConfig({ questions: [{ id: 'q1', text: 'Foo' }] })).toThrow(
		'question type required'
	);
});

test('rejects free-text question type', () => {
	expect(() =>
		validateSurveyConfig({ questions: [{ id: 'q1', text: 'Foo', type: 'text' }] })
	).toThrow('invalid question type');
});

test('dimension references must match question ids', () => {
	const config = {
		questions: [{ id: 'q1', text: 'Age', type: 'number', bins: [0, 30, 60] }],
		dimensions: [{ xAxis: 'q1', yAxis: 'q_nonexistent', chartType: 'scatter' }]
	};
	expect(() => validateSurveyConfig(config)).toThrow('unknown question id');
});

test('size axis must match a question id', () => {
	const config = {
		...valid,
		dimensions: [{ xAxis: 'q1', yAxis: 'q3', sizeAxis: 'nope', chartType: 'bubble' }]
	};
	expect(() => validateSurveyConfig(config)).toThrow('unknown question id');
});

test('rejects invalid chart type, duplicate ids, bad choice and range questions', () => {
	expect(() =>
		validateSurveyConfig({ ...valid, dimensions: [{ xAxis: 'q1', yAxis: 'q3', chartType: 'pie' }] })
	).toThrow('invalid chart type');
	expect(() =>
		validateSurveyConfig({
			questions: [
				{ id: 'q1', text: 'A', type: 'number', bins: [0, 10] },
				{ id: 'q1', text: 'B', type: 'number', bins: [0, 10] }
			]
		})
	).toThrow('duplicate question id');
	expect(() =>
		validateSurveyConfig({ questions: [{ id: 'q1', text: 'A', type: 'single-choice', options: ['x'] }] })
	).toThrow('at least two options');
	expect(() =>
		validateSurveyConfig({
			questions: [{ id: 'q1', text: 'A', type: 'range', range: { min: 5, max: 5 } }]
		})
	).toThrow('min < max');
});

test('visualization must reference an existing dimension', () => {
	expect(() => validateSurveyConfig({ ...valid, visualizations: [{ dimensionIndex: 3 }] })).toThrow(
		'existing dimension'
	);
});

test('validateSurveyConfig returns a normalized config without unknown fields', () => {
	const result = validateSurveyConfig({
		questions: [
			{ id: 'q1', text: 'A', type: 'number', unit: 'kW', bins: [0, 10], extra: 1, options: ['x', 'y'] }
		],
		distributions: ['q1'],
		epsilon: 2,
		hacked: true
	});
	expect(result).toEqual({
		questions: [{ id: 'q1', text: 'A', type: 'number', unit: 'kW', bins: [0, 10] }],
		dimensions: [],
		visualizations: [],
		distributions: ['q1'],
		epsilon: 2
	});
	expect(() =>
		validateSurveyConfig({
			questions: [{ id: 'q1', text: 'A', type: 'number', unit: 5, bins: [0, 10] }]
		})
	).toThrow('unit');
});

test('rejects epsilon outside 2..8 or not a multiple of 0.5', () => {
	for (const epsilon of [1.5, 8.5, 6.2]) {
		expect(() => validateSurveyConfig({ ...valid, epsilon })).toThrow(
			'epsilon must be between 2 and 8 in steps of 0.5'
		);
	}
	expect(() => validateSurveyConfig({ ...valid, epsilon: 6 })).not.toThrow();
	expect(() => validateSurveyConfig({ ...valid, epsilon: 2.5 })).not.toThrow();
});

test('defaults epsilon to 6 and distributions to an empty list', () => {
	const { epsilon, distributions, ...rest } = valid;
	// Three views keep the default ε 6 at the ± 2 floor.
	const dimensions = [...(rest.dimensions as object[]), { xAxis: 'q1', yAxis: 'q3', chartType: 'scatter' }];
	const result = validateSurveyConfig({ ...rest, dimensions });
	expect(result.epsilon).toBe(6);
	expect(result.distributions).toEqual([]);
});

test('rejects more than 5 views', () => {
	const twoDimensions = [
		{ xAxis: 'q1', yAxis: 'q3', sizeAxis: 'q2', chartType: 'bubble' },
		{ xAxis: 'q1', yAxis: 'q3', chartType: 'scatter' }
	];
	expect(() =>
		validateSurveyConfig({ ...valid, distributions: ['q1', 'q2', 'q3'], dimensions: twoDimensions })
	).toThrow('at most 5 views per survey');
	expect(() =>
		validateSurveyConfig({ ...valid, distributions: ['q1', 'q2'], dimensions: twoDimensions })
	).not.toThrow();
	expect(() => validateSurveyConfig({ ...valid, distributions: [], dimensions: [], visualizations: [] })).toThrow(
		'at least one view required'
	);
});

test('number questions need ascending bins', () => {
	for (const bins of [undefined, [10], [10, 5]]) {
		expect(() =>
			validateSurveyConfig({
				...valid,
				questions: [{ id: 'q1', text: 'Age', type: 'number', bins }],
				dimensions: [],
				distributions: ['q1']
			})
		).toThrow('number question needs at least two ascending bins');
	}
});

test('multi-choice allows at most 4 options', () => {
	const question = (options: string[]) => ({ id: 'q1', text: 'Tags', type: 'multi-choice', options });
	const base = { ...valid, dimensions: [], visualizations: [], distributions: ['q1'] };
	expect(() =>
		validateSurveyConfig({ ...base, questions: [question(['a', 'b', 'c', 'd', 'e'])] })
	).toThrow('multi-choice questions allow at most 4 options');
	expect(() =>
		validateSurveyConfig({ ...base, questions: [question(['a', 'b', 'c', 'd'])] })
	).not.toThrow();
});

test('size axis must be a range question with integer bounds', () => {
	const withSizeAxis = (sizeAxis: string, questions = valid.questions) => ({
		...valid,
		questions,
		dimensions: [{ xAxis: 'q1', yAxis: 'q3', sizeAxis, chartType: 'bubble' }]
	});
	expect(() => validateSurveyConfig(withSizeAxis('q1'))).toThrow(
		'size axis must be a range question with integer bounds'
	);
	const fractionalRange = valid.questions.map((question) =>
		question.id === 'q2' ? { ...question, range: { min: 0.5, max: 3 } } : question
	);
	expect(() => validateSurveyConfig(withSizeAxis('q2', fractionalRange))).toThrow(
		'size axis must be a range question with integer bounds'
	);
});

test('distributions must reference existing questions', () => {
	expect(() => validateSurveyConfig({ ...valid, distributions: ['x'] })).toThrow(
		'unknown question id: x'
	);
});

test('countViews counts size axes as extra views', () => {
	expect(
		countViews({
			distributions: ['q1', 'q2'],
			dimensions: [{ xAxis: 'q1', yAxis: 'q3', sizeAxis: 'q2', chartType: 'bubble' }]
		})
	).toBe(4);
});

test('rejects ranges spanning more than one million', () => {
	const wide = valid.questions.map((question) =>
		question.id === 'q2' ? { ...question, range: { min: 0, max: 1_000_001 } } : question
	);
	expect(() => validateSurveyConfig({ ...valid, questions: wide })).toThrow(
		'range must span at most 1000000'
	);
	const edge = valid.questions.map((question) =>
		question.id === 'q2' ? { ...question, range: { min: 0, max: 1_000_000 } } : question
	);
	expect(() => validateSurveyConfig({ ...valid, questions: edge })).not.toThrow();
});

test('rejects number bins whose formatted labels collide', () => {
	const colliding = valid.questions.map((question) =>
		question.id === 'q1' ? { ...question, bins: [1000, 1040] } : question
	);
	expect(() => validateSurveyConfig({ ...valid, questions: colliding })).toThrow(
		'bin edges must produce distinct labels'
	);
});

const choiceQuestions: Question[] = [
	{ id: 'q1', text: 'A', type: 'single-choice', options: ['x', 'y'] }
];

function renderBuilder(distributions: string[], epsilon = 6) {
	return render(SurveyBuilder, {
		props: { questions: choiceQuestions, dimensions: [], distributions, epsilon }
	});
}

function saveButton(view: ReturnType<typeof renderBuilder>): HTMLButtonElement {
	return view.getByRole('button', { name: /Umfrage erstellen/ }) as HTMLButtonElement;
}

test('view counter blocks saving above five views', () => {
	const view = renderBuilder(['q1', 'q1', 'q1', 'q1', 'q1', 'q1']);
	expect(view.getByText('6 von 5 Ansichten')).toBeTruthy();
	expect(saveButton(view).disabled).toBe(true);
});

test('view counter blocks saving at zero views and allows one to five', () => {
	const zero = renderBuilder([]);
	expect(saveButton(zero).disabled).toBe(true);
	zero.unmount();
	// A single view reaches the ± 2 noise floor only at ε 2.
	const one = renderBuilder(['q1'], 2);
	expect(one.getByText('1 von 5 Ansichten')).toBeTruthy();
	expect(saveButton(one).disabled).toBe(false);
});

test('switching a number question away and back shows an empty bins field', async () => {
	const questions: Question[] = [{ id: 'q1', text: 'A', type: 'number', bins: [] }];
	const view = render(SurveyBuilder, {
		props: { questions, dimensions: [], distributions: [], epsilon: 6 }
	});
	const binsField = () => view.getByPlaceholderText('0; 1000; 5000') as HTMLInputElement;
	await fireEvent.input(binsField(), { target: { value: '0; 1000' } });
	expect(binsField().value).toBe('0; 1000');
	const typeSelect = view.getByLabelText('Typ') as HTMLSelectElement;
	await fireEvent.change(typeSelect, { target: { value: 'single-choice' } });
	await fireEvent.change(view.getByLabelText('Typ'), { target: { value: 'number' } });
	expect(binsField().value).toBe('');
});

test('shows an inline error for an unparseable bin edge', async () => {
	const questions: Question[] = [{ id: 'q1', text: 'A', type: 'number', bins: [] }];
	const view = render(SurveyBuilder, {
		props: { questions, dimensions: [], distributions: [], epsilon: 6 }
	});
	await fireEvent.input(view.getByPlaceholderText('0; 1000; 5000'), {
		target: { value: '3x0; 5' }
	});
	expect(view.getByText('Ungültige Grenze: 3x0')).toBeTruthy();
});

test('rejects choice questions with repeated options', () => {
	for (const type of ['single-choice', 'multi-choice']) {
		expect(() =>
			validateSurveyConfig({
				...valid,
				questions: [{ id: 'q1', text: 'Pick', type, options: ['A', 'A', 'B'] }],
				dimensions: [],
				visualizations: [],
				distributions: ['q1'],
				epsilon: 2
			})
		).toThrow('options must be unique');
	}
});

test('rejects range questions whose default classes print the same label', () => {
	const colliding = valid.questions.map((question) =>
		question.id === 'q2' ? { ...question, range: { min: 1000, max: 1060 } } : question
	);
	expect(() => validateSurveyConfig({ ...valid, questions: colliding })).toThrow(
		'bin edges must produce distinct labels'
	);
});

const threeChoiceQuestions: Question[] = [
	{ id: 'q1', text: 'A', type: 'single-choice', options: ['x', 'y'] },
	{ id: 'q2', text: 'B', type: 'single-choice', options: ['x', 'y'] },
	{ id: 'q3', text: 'C', type: 'single-choice', options: ['x', 'y'] }
];

test('creation policy rejects a config whose views would get less than ± 2 noise', () => {
	const tooSharp = validateSurveyConfig({ questions: threeChoiceQuestions, distributions: ['q1'], epsilon: 6 });
	expect(() => assertCreationPolicy(tooSharp)).toThrow(
		'noise too small: choose a smaller epsilon or more views'
	);
	const enoughNoise = validateSurveyConfig({
		questions: threeChoiceQuestions,
		distributions: ['q1', 'q2', 'q3'],
		epsilon: 6
	});
	expect(() => assertCreationPolicy(enoughNoise)).not.toThrow();
});

test('loading a stored survey does not apply the creation policy', () => {
	expect(() =>
		validateSurveyConfig({ questions: threeChoiceQuestions, distributions: ['q1'], epsilon: 6 })
	).not.toThrow();
});

test('builder shows ± per view and blocks saving below ± 2', () => {
	const view = render(SurveyBuilder, {
		props: { questions: choiceQuestions, dimensions: [], distributions: ['q1'], epsilon: 6 }
	});
	expect(view.getAllByText('± 0').length).toBeGreaterThan(0);
	expect(view.getByText(/Zu wenig Rauschen/)).toBeTruthy();
	expect(saveButton(view).disabled).toBe(true);
	view.unmount();
	const enough = render(SurveyBuilder, {
		props: { questions: choiceQuestions, dimensions: [], distributions: ['q1'], epsilon: 2 }
	});
	expect(enough.getAllByText('± 2').length).toBeGreaterThan(0);
	expect(enough.queryByText(/Zu wenig Rauschen/)).toBeNull();
	expect(saveButton(enough).disabled).toBe(false);
});

test('a thousands separator gets its own hint', async () => {
	const questions: Question[] = [{ id: 'q1', text: 'A', type: 'number', bins: [] }];
	const view = render(SurveyBuilder, {
		props: { questions, dimensions: [], distributions: [], epsilon: 6 }
	});
	await fireEvent.input(view.getByPlaceholderText('0; 1000; 5000'), {
		target: { value: '0; 1.000' }
	});
	expect(view.getByText('Ungültige Grenze: 1.000 — Tausenderpunkt bitte weglassen')).toBeTruthy();
});

test('saving is blocked while a bin edge is invalid', async () => {
	const questions: Question[] = [{ id: 'q1', text: 'A', type: 'number', bins: [0, 10] }];
	const view = render(SurveyBuilder, {
		props: { questions, dimensions: [], distributions: ['q1'], epsilon: 2 }
	});
	expect(saveButton(view).disabled).toBe(false);
	const binsField = view.getByPlaceholderText('0; 1000; 5000');
	await fireEvent.input(binsField, { target: { value: '0; 1x0' } });
	expect(saveButton(view).disabled).toBe(true);
	expect(view.getByText(/Klassengrenzen korrigieren/)).toBeTruthy();
	await fireEvent.input(binsField, { target: { value: '0; 10' } });
	expect(saveButton(view).disabled).toBe(false);
});

test('removing a question with an invalid bin edge unblocks saving', async () => {
	const questions: Question[] = [
		{ id: 'q1', text: 'A', type: 'number', bins: [0, 10] },
		{ id: 'q2', text: 'B', type: 'single-choice', options: ['x', 'y'] }
	];
	const view = render(SurveyBuilder, {
		props: { questions, dimensions: [], distributions: ['q2'], epsilon: 2 }
	});
	await fireEvent.input(view.getByPlaceholderText('0; 1000; 5000'), { target: { value: 'x' } });
	expect(saveButton(view).disabled).toBe(true);
	await fireEvent.click(view.getAllByRole('button', { name: 'Entfernen' })[0]);
	expect(saveButton(view).disabled).toBe(false);
});

test('distributions must not repeat a question', () => {
	expect(() =>
		validateSurveyConfig({
			questions: threeChoiceQuestions,
			distributions: ['q1', 'q2', 'q1'],
			epsilon: 6
		})
	).toThrow('distributions must not repeat a question');
});
