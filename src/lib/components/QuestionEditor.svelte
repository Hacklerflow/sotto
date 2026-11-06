<script lang="ts">
	import { parseBinEdges } from '../client/bin-parsing';
	import { MAXIMUM_MULTI_CHOICE_OPTIONS, type Question, type QuestionType } from '../types/survey';

	let {
		questions = $bindable(),
		hasBinErrors = $bindable(false)
	}: { questions: Question[]; hasBinErrors?: boolean } = $props();

	const typeLabels: Record<QuestionType, string> = {
		number: 'Zahl',
		'single-choice': 'Single-Choice',
		'multi-choice': 'Multi-Choice',
		range: 'Range'
	};

	function nextId(): string {
		let index = questions.length + 1;
		while (questions.some((question) => question.id === `q${index}`)) index += 1;
		return `q${index}`;
	}

	function addQuestion() {
		questions.push({ id: nextId(), text: '', type: 'number' });
	}

	function removeQuestion(index: number) {
		const [removed] = questions.splice(index, 1);
		// A new question may reuse the id; it must not inherit the old text or error.
		delete binTexts[removed.id];
		delete binErrors[removed.id];
		refreshBinErrorFlag();
	}

	// Raw text per question so a trailing separator survives while typing.
	let binTexts = $state<Record<string, string>>({});
	let binErrors = $state<Record<string, string>>({});

	// Lets the builder block saving while an edge shown as invalid is not in the model.
	function refreshBinErrorFlag(): void {
		hasBinErrors = Object.keys(binErrors).length > 0;
	}

	function changeType(question: Question, type: QuestionType) {
		question.type = type;
		if (type === 'single-choice' || type === 'multi-choice') question.options ??= ['', ''];
		else delete question.options;
		if (type === 'multi-choice' && question.options) {
			question.options = question.options.slice(0, MAXIMUM_MULTI_CHOICE_OPTIONS);
		}
		// A stale text would show edges that are no longer in the model.
		delete binTexts[question.id];
		delete binErrors[question.id];
		refreshBinErrorFlag();
		if (type === 'number') question.bins = [];
		else delete question.bins;
		if (type === 'range') question.range ??= { min: 1, max: 10 };
		else delete question.range;
	}

	function setOptions(question: Question, field: HTMLTextAreaElement) {
		const lines = field.value.split('\n');
		// The fifth option of a multi-choice question is locked out.
		if (question.type === 'multi-choice' && lines.length > MAXIMUM_MULTI_CHOICE_OPTIONS) {
			question.options = lines.slice(0, MAXIMUM_MULTI_CHOICE_OPTIONS);
			field.value = question.options.join('\n');
			return;
		}
		question.options = lines;
	}

	function setBins(question: Question, text: string) {
		binTexts[question.id] = text;
		const result = parseBinEdges(text);
		if (result.invalidToken !== undefined) {
			binErrors[question.id] = result.thousandsSeparator
				? `Ungültige Grenze: ${result.invalidToken} — Tausenderpunkt bitte weglassen`
				: `Ungültige Grenze: ${result.invalidToken}`;
			refreshBinErrorFlag();
			return;
		}
		delete binErrors[question.id];
		refreshBinErrorFlag();
		question.bins = result.edges;
	}
</script>

<section>
	<h2>Fragen</h2>
	{#each questions as question, index (question.id)}
		<div class="question-card">
			<div class="question-header">
				<span class="question-id">{question.id}</span>
				<button type="button" class="remove-btn" onclick={() => removeQuestion(index)}>Entfernen</button>
			</div>
			<label class="field">
				<span class="label-text">Fragetext</span>
				<input type="text" bind:value={question.text} placeholder="z.B. Wie zufrieden bist du?" />
			</label>
			<label class="field">
				<span class="label-text">Typ</span>
				<select
					value={question.type}
					onchange={(event) => changeType(question, event.currentTarget.value as QuestionType)}
				>
					{#each Object.entries(typeLabels) as [value, label] (value)}
						<option {value}>{label}</option>
					{/each}
				</select>
			</label>
			{#if question.type === 'single-choice' || question.type === 'multi-choice'}
				<label class="field">
					<span class="label-text">Optionen (eine pro Zeile)</span>
					<textarea
						rows="4"
						value={(question.options ?? []).join('\n')}
						oninput={(event) => setOptions(question, event.currentTarget)}
					></textarea>
					{#if question.type === 'multi-choice'}
						<span class="field-hint">Höchstens {MAXIMUM_MULTI_CHOICE_OPTIONS} Optionen.</span>
					{/if}
				</label>
			{/if}
			{#if question.type === 'number' || question.type === 'range'}
				<label class="field">
					<span class="label-text">Einheit (optional)</span>
					<input type="text" bind:value={question.unit} placeholder="z.B. %" />
				</label>
			{/if}
			{#if question.type === 'number'}
				<label class="field">
					<span class="label-text">Klassengrenzen (mit Semikolon getrennt)</span>
					<input
						type="text"
						value={binTexts[question.id] ?? (question.bins ?? []).join('; ')}
						oninput={(event) => setBins(question, event.currentTarget.value)}
						placeholder="0; 1000; 5000"
					/>
					<span class="field-hint">Mindestens zwei aufsteigende Werte. Aus ihnen entstehen die Klassen der Auswertung. Dezimalzahlen mit Komma oder Punkt.</span>
					{#if binErrors[question.id]}
						<span class="field-error" role="alert">{binErrors[question.id]}</span>
					{/if}
				</label>
			{/if}
			{#if question.type === 'range' && question.range}
				<div class="range-row">
					<label class="field">
						<span class="label-text">Minimum</span>
						<input type="number" bind:value={question.range.min} />
					</label>
					<label class="field">
						<span class="label-text">Maximum</span>
						<input type="number" bind:value={question.range.max} />
					</label>
				</div>
			{/if}
		</div>
	{/each}
	<button type="button" class="add-btn" onclick={addQuestion}>Frage hinzufügen</button>
</section>

<style>
	h2 {
		font-size: var(--font-size-h4);
		margin: 0 0 var(--space-2);
	}
	.question-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: 12px;
		margin-bottom: var(--space-2);
	}
	.question-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.question-id {
		font-size: var(--font-size-small);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-muted);
	}
	.remove-btn {
		font-size: var(--font-size-small);
		font-weight: 600;
		background: none;
		border: none;
		color: var(--color-muted);
		cursor: pointer;
		padding: 4px 8px;
		border-radius: 4px;
		transition: color 0.15s;
	}
	.remove-btn:hover {
		color: var(--color-accent);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.label-text {
		font-size: var(--font-size-small);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-muted);
	}
	.field-error {
		font-size: var(--font-size-small);
		color: var(--color-accent);
		font-weight: 600;
	}
	.field-hint {
		font-size: var(--font-size-small);
		color: var(--color-muted);
	}
	input,
	select,
	textarea {
		min-height: 40px;
		font-size: var(--font-size-body);
		font-family: inherit;
		padding: 8px 12px;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-bg);
		color: var(--color-primary);
		transition: border-color 0.15s;
	}
	input:focus,
	select:focus,
	textarea:focus {
		outline: 2px solid var(--color-primary);
		outline-offset: 1px;
	}
	textarea {
		resize: vertical;
	}
	.range-row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-2);
	}
	.add-btn {
		min-height: 40px;
		padding: 0 16px;
		font-size: var(--font-size-body);
		font-weight: 700;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: transparent;
		color: var(--color-primary);
		cursor: pointer;
		transition: border-color 0.15s;
	}
	.add-btn:hover {
		border-color: var(--color-primary);
	}
</style>
