<script lang="ts">
	import {
		countViews,
		EPSILON_MAXIMUM,
		EPSILON_MINIMUM,
		MAXIMUM_VIEWS,
		type Dimension,
		type Question
	} from '../types/survey';
	import DimensionMapper from './DimensionMapper.svelte';
	import QuestionEditor from './QuestionEditor.svelte';

	let {
		questions = $bindable(),
		dimensions = $bindable(),
		distributions = $bindable(),
		epsilon = $bindable(),
		submitting = false
	}: {
		questions: Question[];
		dimensions: Dimension[];
		distributions: string[];
		epsilon: number;
		submitting?: boolean;
	} = $props();

	const epsilonOptions = Array.from(
		{ length: (EPSILON_MAXIMUM - EPSILON_MINIMUM) * 2 + 1 },
		(_, index) => EPSILON_MINIMUM + index / 2
	);

	const views = $derived(countViews({ dimensions, distributions }));
	const saveBlocked = $derived(views < 1 || views > MAXIMUM_VIEWS || submitting);

	// A removed question must not stay behind as a hidden view.
	$effect(() => {
		const known = distributions.filter((id) => questions.some((question) => question.id === id));
		if (known.length !== distributions.length) distributions = known;
	});

	function toggleDistribution(id: string, checked: boolean) {
		if (checked && !distributions.includes(id)) distributions.push(id);
		if (!checked) distributions = distributions.filter((entry) => entry !== id);
	}
</script>

<QuestionEditor bind:questions />

<section>
	<h2>Verteilungen</h2>
	<p class="hint">Für die gewählten Fragen wird die Häufigkeitsverteilung veröffentlicht.</p>
	{#each questions as question (question.id)}
		<label class="check">
			<input
				type="checkbox"
				checked={distributions.includes(question.id)}
				onchange={(event) => toggleDistribution(question.id, event.currentTarget.checked)}
			/>
			<span>{question.text || question.id}</span>
		</label>
	{/each}
</section>

<DimensionMapper {questions} bind:dimensions />

<section>
	<h2>Genauigkeit</h2>
	<label class="field">
		<span class="label-text">Datenschutzstärke ε</span>
		<select bind:value={epsilon}>
			{#each epsilonOptions as option (option)}
				<option value={option}>{String(option).replace('.', ',')}</option>
			{/each}
		</select>
	</label>
	<p class="hint">Kleiner = anonymer, aber ungenauer</p>
</section>

<p class="counter" class:over={views > MAXIMUM_VIEWS}>
	<span>{views} von {MAXIMUM_VIEWS} Ansichten</span>
</p>
{#if views < 1}
	<p class="hint">Mindestens eine Ansicht (Verteilung oder Dimension) ist nötig.</p>
{/if}

<button type="submit" class="submit-btn" disabled={saveBlocked}>
	{submitting ? 'Wird erstellt …' : 'Umfrage erstellen & einladen'}
</button>

<style>
	h2 {
		font-size: var(--font-size-h4);
		margin: 0 0 var(--space-2);
	}
	.hint {
		font-size: var(--font-size-small);
		color: var(--color-muted);
		margin: 0 0 var(--space-2);
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		margin-bottom: 4px;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-bottom: var(--space-1);
	}
	.label-text {
		font-size: var(--font-size-small);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-muted);
	}
	select {
		min-height: 40px;
		max-width: 8rem;
		font-size: var(--font-size-body);
		font-family: inherit;
		padding: 8px 12px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		color: var(--color-primary);
	}
	.counter {
		font-weight: 700;
		margin: 0;
	}
	.counter.over {
		color: var(--color-accent);
	}
	.submit-btn {
		justify-self: start;
		padding: 12px 28px;
		background: var(--color-primary);
		color: var(--color-bg);
		border: none;
		border-radius: 8px;
		font-weight: 700;
		font-size: inherit;
		cursor: pointer;
	}
	.submit-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
</style>
