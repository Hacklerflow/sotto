// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import LandingPage from '../src/routes/+page.svelte';
import TrustPage from '../src/routes/trust/+page.svelte';
import ExpertPage from '../src/routes/trust/expert/+page.svelte';
import SurveyTrustPage from '../src/routes/survey/[id]/trust/+page.svelte';
import TrustBadge from '../src/lib/components/TrustBadge.svelte';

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
