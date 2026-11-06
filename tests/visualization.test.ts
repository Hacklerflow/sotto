// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import HeroNumber from '../src/lib/components/HeroNumber.svelte';
import ResultsPage from '../src/routes/survey/[id]/results/+page.svelte';
import { barOption, bubbleOption, sankeyOption, scatterOption } from '../src/lib/charts/options';
import { boldContrastTheme, SIGNAL_COLORS } from '../src/lib/charts/theme';
import type { AggregatedData, AggregatedDimension } from '../src/lib/server/aggregator';

const dimension: AggregatedDimension = {
	index: 0,
	chartType: 'sankey',
	xAxis: 'a',
	yAxis: 'b',
	points: [
		{ x: 'Gallery', y: 'High', count: 6 },
		{ x: 'Online', y: 'High', count: 4 }
	],
	flows: [
		{ source: 'Gallery', target: 'High', count: 6 },
		{ source: 'Online', target: 'High', count: 4 }
	],
	plusMinus: 0
};

test('HeroNumber renders value prominently with context', () => {
	const { getByText } = render(HeroNumber, {
		props: { value: 10, context: 'von 30', subtitle: 'leben von Kunst' }
	});
	const heroEl = getByText('10');
	expect(heroEl.style.fontSize).toMatch(/9[0-9]px|1[0-2][0-9]px/);
	expect(getByText('von 30')).toBeTruthy();
	expect(getByText('leben von Kunst')).toBeTruthy();
});

test('theme uses the signal colors and no gridlines', () => {
	expect(boldContrastTheme.color).toEqual([...SIGNAL_COLORS]);
	expect(boldContrastTheme.valueAxis.splitLine.show).toBe(false);
});

test('sankey keeps same labels on both sides as distinct nodes', () => {
	const option = sankeyOption({
		...dimension,
		flows: [{ source: 'Ja', target: 'Ja', count: 5 }]
	}) as { series: { data: { name: string }[] }[] };
	expect(option.series[0].data.map((node) => node.name)).toEqual(['x:Ja', 'y:Ja']);
});

test('scatter symbol size grows with count', () => {
	const option = scatterOption({
		...dimension,
		points: [
			{ x: '1', y: '1', count: 3 },
			{ x: '2', y: '2', count: 12 }
		]
	}) as { series: { data: { symbolSize: number }[] }[] };
	const [small, large] = option.series[0].data;
	expect(large.symbolSize).toBeGreaterThan(small.symbolSize);
});

test('bar stacks counts per y group', () => {
	const option = barOption(dimension) as { series: { name: string; data: number[] }[] };
	expect(option.series).toHaveLength(1);
	expect(option.series[0].data).toEqual([6, 4]);
});

vi.mock('../src/lib/charts/mount-chart', () => ({ mountChart: async () => () => undefined }));
vi.mock('../src/lib/client/blind-requester', () => ({ resumePendingSubmission: async () => undefined }));

const resultsConfig = {
	questions: [
		{ id: 'a', text: 'Frage A', type: 'single-choice' as const, options: ['x', 'y'] },
		{ id: 'b', text: 'Frage B', type: 'single-choice' as const, options: ['x', 'y'] },
		{ id: 's', text: 'Größe', type: 'range' as const, range: { min: 0, max: 10 } }
	],
	dimensions: [{ xAxis: 'a', yAxis: 'b', sizeAxis: 's', chartType: 'bubble' as const }],
	visualizations: [],
	distributions: ['a'],
	epsilon: 6
};

function resultsProps(aggregatedData: AggregatedData) {
	return {
		data: {
			surveyId: 'id',
			results: {
				state: 'ready' as const,
				title: 'T',
				config: resultsConfig,
				frozenAt: '2026-01-01T00:00:00.000Z',
				aggregatedData
			}
		}
	};
}

const resultsData: AggregatedData = {
	responseCount: 17,
	epsilon: 6,
	dimensions: [
		{
			index: 0,
			chartType: 'bubble',
			xAxis: 'a',
			yAxis: 'b',
			sizeAxis: 's',
			points: [{ x: 'x', y: 'y', count: 5, size: 4 }],
			plusMinus: 3
		}
	],
	categories: [
		{ questionId: 'a', questionText: 'Frage A', entries: [{ label: 'x', count: 9 }], plusMinus: 2 }
	]
};

test('results show the noise interval per view', () => {
	const { getByText, getAllByText, queryByText } = render(ResultsPage, {
		props: resultsProps(resultsData)
	});
	// The bubble's ± applies to its counts only (its means carry no stated ±).
	expect(getAllByText('Anzahlen bewusst verrauscht: ± 3 (in 9 von 10 Fällen)').length).toBe(1);
	expect(getAllByText('Werte bewusst verrauscht: ± 2 (in 9 von 10 Fällen)').length).toBe(1);
	expect(getByText('17')).toBeTruthy();
	expect(queryByText(/ausgeblendet/)).toBeNull();
});

test('bubble view states its population and that means are noisy', () => {
	const { getByText } = render(ResultsPage, { props: resultsProps(resultsData) });
	expect(getByText('Personen mit Angabe zu allen drei Fragen')).toBeTruthy();
	expect(
		getByText(
			'Die Größen (Mittelwerte) sind ebenfalls verrauscht, ohne eigene ±-Angabe; das ± gilt nur für die Anzahlen.'
		)
	).toBeTruthy();
});

test('bubble sizes are labelled as approximate', () => {
	const option = bubbleOption(resultsData.dimensions[0]) as {
		series: { label: { formatter: (parameters: { value: number[] }) => string } }[];
	};
	expect(option.series[0].label.formatter({ value: [0, 0, 4] })).toBe('≈ 4');
});
