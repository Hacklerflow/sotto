<script lang="ts">
	import TrustBadge from '../../../../lib/components/TrustBadge.svelte';

	type TrustData = {
		invited: number;
		responded: number;
		thresholdMet: boolean;
		requiredCount: number;
		publicKey: string;
		epsilon: number | null;
	};
	let { data }: { data: TrustData } = $props();
	let copied = $state(false);

	async function copyKey() {
		await navigator.clipboard.writeText(data.publicKey);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
</script>

<svelte:head><title>Vertrauen in diese Umfrage</title></svelte:head>

<main>
	<h1>Vertrauen in diese Umfrage</h1>
	<p class="lead">Transparenz über den Anonymisierungsprozess dieser Umfrage.</p>

	<div class="stats">
		<div class="stat-card">
			<span class="stat-value">{data.invited}</span>
			<span class="stat-label">Eingeladen</span>
		</div>
		<div class="stat-card">
			<span class="stat-value">{data.responded}</span>
			<span class="stat-label">Geantwortet</span>
		</div>
		<div class="stat-card" class:met={data.thresholdMet}>
			<span class="stat-value">{data.thresholdMet ? '✓' : data.requiredCount}</span>
			<span class="stat-label">{data.thresholdMet ? 'Schwelle erreicht' : `von ${data.requiredCount} nötig`}</span>
		</div>
	</div>

	<section class="key-section">
		<h2>Anonymitätsbudget ε</h2>
		<p class="key-hint">
			Für diese Umfrage gilt ε = {data.epsilon === null ? 'unbekannt' : String(data.epsilon).replace('.', ',')}.
			Das ist die Obergrenze für das, was die veröffentlichten Zahlen über eine einzelne Person
			verraten. Es verteilt sich gleichmäßig auf alle Ansichten der Umfrage. Je kleiner ε, desto
			stärker das Rauschen. Es wurde beim Anlegen festgelegt und lässt sich nicht mehr ändern.
		</p>
		<ul class="promise">
			<li>Veröffentlicht werden nur verrauschte Zahlen. Unter jeder Ansicht steht die Unschärfe.</li>
			<li>Antworten werden während der Umfrage nur in Bündeln von mindestens 3 in der Antwort-Datenbank gespeichert.</li>
			<li>Nach dem Einfrieren gibt es keine Rohantworten mehr, nur noch die veröffentlichten Ergebnisse und die Teilnehmerzahl.</li>
			<li>Die eingeladenen Namen sind für alle Teilnehmenden vor dem Antworten sichtbar.</li>
			<li>
				Nicht geschützt: Während die Umfrage läuft, liegen die Antworten ohne Namen, aber unverrauscht in der Datenbank. Wer Zugriff auf die Datenbank hat und Merkmale einer Person kennt, kann deren Antwort erkennen. Nach dem Einfrieren sind sie gelöscht.
			</li>
			<li>
				Ebenfalls nicht geschützt: ein Betreiber, der den ausgelieferten Code verändert oder den
				Arbeitsspeicher des Servers live mitschneidet, und Eingeladene, die sich mit dem Ersteller absprechen.
			</li>
		</ul>
	</section>

	<section class="key-section">
		<h2>Öffentlicher Schlüssel</h2>
		<p class="key-hint">Damit lässt sich die Signaturkette dieser Umfrage unabhängig prüfen.</p>
		<textarea readonly rows="6" aria-label="Öffentlicher Schlüssel (Base64, SPKI)">{data.publicKey}</textarea>
		<button type="button" class="copy-btn" onclick={copyKey}>
			{copied ? '✓ Kopiert' : 'Schlüssel kopieren'}
		</button>
	</section>

	<footer class="trust"><TrustBadge /></footer>
</main>

<style>
	main {
		max-width: 48rem;
		margin: 0 auto;
		padding: var(--space-3) var(--space-2);
	}
	h1 {
		font-size: var(--font-size-h2);
		margin: 0 0 var(--space-1);
	}
	h2 {
		font-size: var(--font-size-h4);
		margin: 0 0 var(--space-1);
	}
	.lead {
		color: var(--color-muted);
		line-height: 1.6;
		margin: 0 0 var(--space-4);
	}
	.stats {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-2);
		margin-bottom: var(--space-4);
	}
	.stat-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: 12px;
		text-align: center;
	}
	.stat-card.met {
		border-color: var(--color-primary);
	}
	.stat-value {
		font-size: var(--font-size-h2);
		font-weight: 900;
		line-height: 1;
	}
	.stat-label {
		font-size: var(--font-size-small);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-muted);
	}
	.key-section {
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: 12px;
		margin-bottom: var(--space-3);
	}
	.key-hint {
		color: var(--color-muted);
		font-size: var(--font-size-small);
		margin: 0 0 var(--space-2);
	}
	textarea {
		width: 100%;
		box-sizing: border-box;
		font-family: monospace;
		font-size: 0.85rem;
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-surface);
		resize: none;
		color: var(--color-primary);
	}
	.promise {
		margin: 0;
		padding-left: var(--space-3);
		line-height: 1.7;
		color: var(--color-muted);
	}
	.copy-btn {
		margin-top: var(--space-2);
		min-height: 40px;
		padding: 0 16px;
		font-size: var(--font-size-small);
		font-weight: 700;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: transparent;
		color: var(--color-primary);
		cursor: pointer;
		transition: border-color 0.15s;
	}
	.copy-btn:hover {
		border-color: var(--color-primary);
	}
	.trust {
		padding-top: var(--space-2);
	}
	@media (max-width: 480px) {
		.stats {
			grid-template-columns: 1fr;
		}
	}
</style>
