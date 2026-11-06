// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import TrustPage from '../src/routes/trust/+page.svelte';
import ExpertPage from '../src/routes/trust/expert/+page.svelte';
import SurveyTrustPage from '../src/routes/survey/[id]/trust/+page.svelte';
import TrustBadge from '../src/lib/components/TrustBadge.svelte';

test('TrustBadge links to trust page', () => {
	const { getByRole } = render(TrustBadge);
	const link = getByRole('link');
	expect(link.getAttribute('href')).toBe('/trust');
	expect(link.textContent).toContain('anonym');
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
