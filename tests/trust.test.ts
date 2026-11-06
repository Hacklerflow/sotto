// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { render } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import LandingPage from '../src/routes/+page.svelte';
import TrustPage from '../src/routes/trust/+page.svelte';
import ExpertPage from '../src/routes/trust/expert/+page.svelte';
import SurveyTrustPage from '../src/routes/survey/[id]/trust/+page.svelte';
import TrustBadge from '../src/lib/components/TrustBadge.svelte';
import InvitePage from '../src/routes/invite/[token]/+page.svelte';
import SurveyPage from '../src/routes/survey/[id]/+page.svelte';
import ResultsPage from '../src/routes/survey/[id]/results/+page.svelte';

test('TrustBadge links to trust page', () => {
	const { getByRole } = render(TrustBadge);
	const link = getByRole('link');
	expect(link.getAttribute('href')).toBe('/trust');
	expect(link.textContent).toContain('Anonym');
});

const OBSOLETE_CLAIMS = [/k-Anonymität/, /physisch getrennt/, /mathematisch unmöglich/, /unterdrückt/];

test('trust page states what is not protected', () => {
	for (const page of [TrustPage, ExpertPage]) {
		const { container, unmount } = render(page as typeof ExpertPage, { props: { data: { buildHash: 'abc' } } });
		const text = container.textContent ?? '';
		expect(text).toContain('verändert');
		expect(text).toContain('Arbeitsspeicher');
		expect(text).toMatch(/Differential[- ]Privacy/);
		for (const claim of OBSOLETE_CLAIMS) expect(text).not.toMatch(claim);
		unmount();
	}
});

test('survey trust page shows epsilon', () => {
	const { container } = render(SurveyTrustPage, {
		props: {
			data: {
				invited: 12,
				responded: 11,
				thresholdMet: true,
				requiredCount: 10,
				publicKey: 'key',
				epsilon: 4.5
			}
		}
	});
	expect(container.textContent).toContain('4,5');
	expect(container.textContent).toContain('ε');
});

test('landing page and badge carry no obsolete claims', () => {
	const landing = render(LandingPage).container.textContent ?? '';
	const badge = render(TrustBadge).container.textContent ?? '';
	for (const text of [landing, badge]) {
		for (const claim of [...OBSOLETE_CLAIMS, /Kryptographisch/, /nicht durch Versprechen/])
			expect(text).not.toMatch(claim);
	}
	expect(landing).toContain('Differential Privacy');
	expect(landing).toContain('zwei getrennten Datenbanken');
});

test('trust texts scope the bundle promise to the running survey', () => {
	const { container } = render(TrustPage, { props: { data: { buildHash: 'abc' } } } as never);
	expect(container.textContent).toContain('Während der Umfrage werden Antworten nur in Bündeln');
	const expert = render(ExpertPage, { props: { data: { buildHash: 'abc' } } });
	expect(expert.container.textContent).toContain('bei Mehrfachauswahl 2 × Anzahl Optionen');
});

const DATABASE_CAVEAT =
	'Während die Umfrage läuft, liegen die Antworten ohne Namen, aber unverrauscht in der Datenbank.';

// Claims that are false for v2: v1 rationale, "nobody can trace", cryptographic or mathematical
// protection of the answers themselves.
const OVERCLAIMS = [
	...OBSOLETE_CLAIMS,
	/kryptografisch geschützt/,
	/kryptografisch anonymisiert/,
	/niemand kann nachvollziehen/,
	/mathematisch/,
	/nicht durch Versprechen/,
	/Verbindungswechsel/,
	/damit sich niemand herauslesen/
];

function collapsedText(text: string | null): string {
	return (text ?? '').replace(/\s+/g, ' ');
}

test('every "not protected" list names the open-survey database caveat', () => {
	const surveyTrust = render(SurveyTrustPage, {
		props: {
			data: { invited: 12, responded: 9, thresholdMet: false, requiredCount: 10, publicKey: 'key', epsilon: 6 }
		}
	});
	const texts = [
		collapsedText(render(TrustPage, { props: { data: { buildHash: 'abc' } } } as never).container.textContent),
		collapsedText(render(ExpertPage, { props: { data: { buildHash: 'abc' } } }).container.textContent),
		collapsedText(surveyTrust.container.textContent)
	];
	for (const text of texts) {
		expect(text).toContain(DATABASE_CAVEAT);
		expect(text).toContain('Nach dem Einfrieren sind sie gelöscht.');
	}
	expect(texts[2]).toContain('in der Antwort-Datenbank gespeichert');
	expect(texts[1]).toContain('in der Regel bis zu 2');
});

test('meta tags, invite, survey and results pages carry no overclaims', () => {
	const surveyConfig = {
		questions: [{ id: 'q1', text: 'Frage', type: 'single-choice' as const, options: ['a', 'b'] }],
		dimensions: [],
		visualizations: [],
		distributions: ['q1'],
		epsilon: 2
	};
	const texts = [
		readFileSync('src/app.html', 'utf8'),
		render(InvitePage, {
			props: { data: { valid: true, error: null, surveyTitle: 'Umfrage' }, form: null }
		} as never).container.textContent ?? '',
		render(SurveyPage, {
			props: {
				data: {
					surveyId: '00000000-0000-4000-8000-000000000002',
					participation: {
						state: 'open',
						title: 'Umfrage',
						config: surveyConfig,
						alreadySigned: false,
						inviteeNames: ['Anna']
					}
				}
			}
		} as never).container.textContent ?? '',
		render(ResultsPage, {
			props: {
				data: {
					surveyId: '00000000-0000-4000-8000-000000000003',
					results: { state: 'waiting', title: 'Umfrage', responseCount: 3, requiredCount: 10 }
				}
			}
		} as never).container.textContent ?? ''
	];
	for (const text of texts) {
		for (const claim of OVERCLAIMS) expect(collapsedText(text)).not.toMatch(claim);
	}
});

test('bubble captions tie the ± to the counts and say the means carry no ±', () => {
	const config = {
		questions: [
			{ id: 'group', text: 'Gruppe', type: 'single-choice' as const, options: ['A', 'B'] },
			{ id: 'kind', text: 'Art', type: 'single-choice' as const, options: ['p', 'q'] },
			{ id: 'amount', text: 'Menge', type: 'range' as const, range: { min: 1, max: 10 } }
		],
		dimensions: [{ xAxis: 'group', yAxis: 'kind', sizeAxis: 'amount', chartType: 'bubble' as const }],
		visualizations: [],
		distributions: [],
		epsilon: 4
	};
	const { container } = render(ResultsPage, {
		props: {
			data: {
				surveyId: '00000000-0000-4000-8000-000000000004',
				results: {
					state: 'ready',
					title: 'Umfrage',
					config,
					frozenAt: '2026-11-06T00:00:00.000Z',
					aggregatedData: {
						responseCount: 12,
						epsilon: 4,
						dimensions: [
							{ index: 0, chartType: 'bubble', xAxis: 'group', yAxis: 'kind', sizeAxis: 'amount', points: [], plusMinus: 2 }
						],
						categories: []
					}
				}
			}
		}
	} as never);
	const text = collapsedText(container.textContent);
	expect(text).toContain('Anzahlen bewusst verrauscht: ± 2');
	expect(text).toContain('ohne eigene ±-Angabe');
});
