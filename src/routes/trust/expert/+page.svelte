<script lang="ts">
	let { data }: { data: { buildHash: string } } = $props();
</script>

<svelte:head><title>Sotto: Technische Architektur</title></svelte:head>

<main>
	<a href="/trust" class="back">&larr; Übersicht</a>

	<h1>Technische Architektur</h1>
	<p class="lead">
		Diese Seite beschreibt die kryptografischen und architektonischen Maßnahmen,
		die Sotto einsetzt, um Antworten zu anonymisieren, und nennt offen, wogegen sie nicht schützen.
	</p>

	<section>
		<h2>Blind RSA Signatures (RSABSSA)</h2>
		<p>
			Sotto verwendet <strong>RSABSSA-SHA384-PSS-Deterministic</strong> nach RFC 9474.
			Jede Umfrage generiert ein eigenes 2048-Bit-RSA-Schlüsselpaar. Der öffentliche Schlüssel
			ist unter <code>/survey/&lt;id&gt;/trust</code> einsehbar.
		</p>
		<p>
			Die Implementierung nutzt <code>@cloudflare/blindrsa-ts</code> — die Referenzimplementierung
			von Cloudflare, die direkt die Web Crypto API verwendet.
		</p>
		<div class="code-block">
			<div class="code-label">Protokollablauf</div>
			<pre><code>Client                              Server
  │                                    │
  │  1. POST /redeem (invitation)      │
  │ ──────────────────────────────────► │ markiert Einladung als eingelöst
  │                                    │
  │  blindedMsg = blind(token, pubKey) │
  │  2. POST /sign (blindedMsg)        │
  │ ──────────────────────────────────► │ signiert blind, ohne token zu kennen
  │  ◄──────────────────────────────── │ blindSig
  │                                    │
  │  sig = finalize(blindSig, inv)     │
  │                                    │
  │  3. POST /submit (answer + sig)    │ eigene Anfrage, kein Session-Cookie
  │ ──────────────────────────────────► │ prüft sig gegen pubKey
  │                                    │ legt Antwort in den Mix-Pool
  │                                    │ (Arbeitsspeicher, Bündel ab 3)</code></pre>
		</div>
		<p>
			Entscheidend: Die Einreichung ist eine eigene Anfrage ohne Cookie und ohne Referrer, die
			der Browser zufällig um 1 bis 30 Sekunden verzögert absendet. Der Server kann die
			Signatur prüfen, sie aber nicht der Signieranfrage zuordnen. IP-Adresse und Zeitpunkt
			der Anfragen bleiben ein Restrisiko (siehe unten).
		</p>
	</section>

	<section>
		<h2>Datenbanktrennung und Bündelspeicherung</h2>
		<p>
			Sotto betreibt zwei getrennte PostgreSQL-Datenbanken. Beide laufen auf demselben Host;
			die Trennung besteht in getrennten Datenbanken und getrennten Zugangsdaten, nicht in
			getrennter Hardware.
		</p>
		<div class="db-grid">
			<div class="db-card">
				<h3>Identity-DB</h3>
				<p>Einladungen, E-Mail-Adressen, Einlöse-Status, Gruppen. Weiß wer teilnehmen darf.</p>
			</div>
			<div class="db-card">
				<h3>Answer-DB</h3>
				<p>Umfragen, Schlüsselpaare, anonyme Antworten, Ergebnis-Snapshots. Weiß was geantwortet wurde.</p>
			</div>
		</div>
		<p>
			Es gibt keine Fremdschlüssel, keine gemeinsame Verbindung und keinen JOIN zwischen beiden.
			Die einzige Stelle, die beide liest, ist <code>getSurveyProgress()</code> — diese Funktion
			gibt ausschließlich Anzahlen zurück, keine Zuordnungen.
		</p>
		<p>
			Eingehende Antworten liegen zunächst im Arbeitsspeicher des Servers (Mix-Pool). Während der Umfrage schreibt der Server erst, wenn
			mindestens 3 neue vorliegen, ein Bündel in einer Transaktion in zufälliger Reihenfolge in
			die Answer-DB. Beim Einfrieren wird der Rest (1 bis 2 Antworten) nur im Arbeitsspeicher
			mitgezählt und nie in die Datenbank geschrieben. Antworten tragen keinen Zeitstempel. Die
			Einreichungszeit einer einzelnen Person lässt sich damit nicht mehr ihrer Antwort zuordnen.
			Startet der Server neu, gehen in der Regel bis zu 2 noch nicht geschriebene Antworten pro
			Umfrage verloren, bis die Betroffenen die Umfrage- oder Ergebnisseite erneut öffnen; ihr
			Browser sendet die Antwort dann automatisch noch einmal.
		</p>
		<p>
			Beim Einfrieren der Umfrage werden Rohantworten und verbrauchte Signaturen gelöscht,
			danach räumt PostgreSQL die Tabellen auf. Übrig bleiben die veröffentlichten Ergebnisse,
			die Fragen und die Teilnehmerzahl.
		</p>
	</section>

	<section>
		<h2>Differential Privacy</h2>
		<p>
			Veröffentlicht werden nur verrauschte Zahlen. Pro Umfrage gilt ε-Differential-Privacy mit
			dem ε, das der Ersteller beim Anlegen gewählt hat (2 bis 8, Standard 6) und das unter
			<code>/survey/&lt;id&gt;/trust</code> steht. Das Budget verteilt sich gleichmäßig auf
			höchstens 5 Ansichten. Wird eine Person als „ändert ihre Antwort“ verstanden, ändert
			sich ein Histogramm um höchstens 2 (bei Mehrfachauswahl 2 × Anzahl Optionen; bei
			Gegenüberstellungen das Produkt beider Fragen); das Rauschen wird danach skaliert.
		</p>
		<p>
			Das Rauschen ist ganzzahlig (diskretes Laplace, exakt gesampelt), weil Gleitkomma-Rauschen
			angreifbar ist. Es wird genau einmal beim Einfrieren gezogen und im Ergebnis gespeichert.
			Negative Werte werden auf 0 gesetzt, das kostet nichts. Mittelwerte sind verrauschte
			Summen geteilt durch verrauschte Anzahlen, begrenzt auf den Wertebereich der Frage. Die
			Ergebnisseite nennt unter jeder Ansicht die Unschärfe (in 9 von 10 Fällen).
		</p>
		<p>
			Ergebnisse werden erst eingefroren, wenn mindestens 10 Antworten vorliegen (gespeicherte und
			noch im Pool wartende zusammen). Danach
			ist die Umfrage endgültig geschlossen. Es gibt keinen Export von Einzelantworten, keine
			frei wählbaren Kreuztabellen und keine Korrelationszahlen: Sichtbar sind nur die Ansichten,
			die der Ersteller vor dem Einfrieren festgelegt hat. Die eingeladenen Namen (ohne
			E-Mail-Adressen) sehen alle Teilnehmenden vor dem Antworten.
		</p>
	</section>

	<section>
		<h2>Was Sotto nicht schützt</h2>
		<p>
			Sotto garantiert Anonymität der Antworten, nicht absolute Privatsphäre.
			Signieranfrage und Einreichung kommen normalerweise von derselben IP-Adresse. Sotto
			speichert keine IP-Adressen, und der Webserver führt für Sotto kein Zugriffsprotokoll. Das
			ist aber eine Betriebszusage, kein kryptografisches Versprechen. Wer sich davor schützen
			will, sendet die Antwort über ein anderes Netz, ein VPN oder Tor.
		</p>
		<p>
			Während die Umfrage läuft, liegen die Antworten ohne Namen, aber unverrauscht in der
			Datenbank. Wer Zugriff auf die Datenbank hat und Merkmale einer Person kennt, kann deren
			Antwort erkennen. Nach dem Einfrieren sind sie gelöscht.
		</p>
		<p>
			Nach dem Einfrieren gilt die Garantie gegen jeden, der Datenbanken, Protokolle, die
			Admin-Oberfläche oder die veröffentlichten Ergebnisse einsieht. Sie gilt nicht gegen
			einen Betreiber, der den ausgelieferten Code verändert oder den Arbeitsspeicher des
			Servers live mitschneidet, während die Umfrage läuft. Dagegen hilft nur, den laufenden Build mit dem Quellcode abzugleichen
			(siehe unten), und Vertrauen in den Betrieb. Während der Umfrage kann jemand mit
			Dateizugriff auf die Datenbank im Schreibprotokoll Bündel von 3 sehen, und alte Daten
			können bis zum Überschreiben der Datenträger forensisch auffindbar sein. Das gilt auch
			nach dem Einfrieren: VACUUM und CHECKPOINT geben den Platz frei, überschreiben ihn aber
			nicht sofort. Backups der Answer-DB aus der Laufzeit einer Umfrage enthalten
			Rohantworten.
		</p>
		<p>
			Ebenfalls nicht geschützt: Eingeladene, die sich mit dem Ersteller absprechen. Der
			Ersteller kann Personen einladen, deren Antwort er kontrolliert. Die Teilnehmerliste
			macht fremde Namen sichtbar, verhindert aber keine Absprachen. Das Rauschen begrenzt,
			was solche Mitwissenden über die übrigen Teilnehmenden lernen.
		</p>
	</section>

	<section class="build-section">
		<h2>Build-Transparenz</h2>
		<p>Aktueller Build-Hash: <code class="hash">{data.buildHash}</code></p>
		<p>
			Der Build nutzt <code>npm ci</code> mit einem gepinnten Node-Image. Bitgenaue Reproduzierbarkeit
			ist damit nicht garantiert, aber der Build-Hash erlaubt es, den genauen Quellstand zu prüfen:
			Repository auf den Commit auschecken und den Code mit dem hier beschriebenen Verhalten abgleichen.
		</p>
	</section>

	<section>
		<h2>Quellcode</h2>
		<p>
			Das Repository ist AGPL-3.0 lizenziert. Security-Audits und Pull Requests sind willkommen.
		</p>
	</section>
</main>

<style>
	main {
		max-width: 48rem;
		margin: 0 auto;
		padding: var(--space-3) var(--space-2);
	}
	.back {
		font-size: var(--font-size-small);
		color: var(--color-muted);
		display: inline-block;
		margin-bottom: var(--space-3);
	}
	.back:hover {
		color: var(--color-primary);
	}
	h1 {
		font-size: var(--font-size-h2);
		margin: 0 0 var(--space-2);
	}
	h2 {
		font-size: var(--font-size-h4);
		margin: 0 0 var(--space-1);
	}
	h3 {
		font-size: var(--font-size-h5);
		margin: 0 0 var(--space-1);
	}
	.lead {
		font-size: var(--font-size-h5);
		color: var(--color-muted);
		line-height: 1.6;
		margin: 0 0 var(--space-4);
	}
	section {
		margin-bottom: var(--space-4);
	}
	section p {
		color: var(--color-muted);
		line-height: 1.7;
	}
	code {
		background: var(--color-surface);
		padding: 2px 6px;
		border-radius: 4px;
		font-size: 0.9em;
	}
	.code-block {
		border: 1px solid var(--color-border);
		border-radius: 8px;
		overflow: hidden;
		margin: var(--space-2) 0;
	}
	.code-label {
		font-size: var(--font-size-small);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-muted);
		padding: 8px var(--space-2);
		border-bottom: 1px solid var(--color-border);
		background: var(--color-surface);
	}
	.code-block pre {
		margin: 0;
		padding: var(--space-2);
		overflow-x: auto;
		font-size: 13px;
		line-height: 1.6;
	}
	.code-block code {
		background: none;
		padding: 0;
		border-radius: 0;
		font-size: inherit;
	}
	.db-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-2);
		margin: var(--space-2) 0;
	}
	.db-card {
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: 8px;
	}
	.db-card h3 {
		font-family: monospace;
	}
	.db-card p {
		margin: 0;
		font-size: var(--font-size-small);
	}
	.build-section {
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: 12px;
	}
	.hash {
		font-weight: 600;
		word-break: break-all;
	}
	@media (max-width: 599px) {
		.db-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
