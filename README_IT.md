<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Quale versione abbiamo scelto? Cosa resta da modificare?</b><br>
  CAM gestisce il contesto multimodale degli agenti IA.
</p>

<p align="center">
  <b><a href="#install">Installa</a></b> &nbsp;·&nbsp; <a href="#review">Esempio</a> &nbsp;·&nbsp; <a href="#platforms">Piattaforme</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Immagini, audio, video, PDF e registri degli strumenti.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Italiano &nbsp;·&nbsp; <a href="#languages">18 lingue</a></sub></p>

<a name="install"></a>

## Per iniziare in tre passaggi

**1. Installa il plugin.** Invia questa frase al tuo agente. Individuerà la piattaforma e seguirà la procedura adatta.

> **Prima di installare**　Il proxy locale può leggere il corpo delle richieste e le intestazioni di autenticazione. Per i modelli si applicano le tariffe abituali. Il [passaggio automatico dei PNG](INSTALL.md#visual-handoff), attivo per impostazione predefinita, può trasmettere a un altro fornitore di modelli brevi descrizioni, la scelta della bozza, estratti testuali dei tuoi commenti e, su richiesta, le immagini originali.

```text
Installa Context Attachment Manager per me seguendo
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Poi riavvia l’agente. In Claude Desktop apri una nuova sessione Code. Per fare a mano, consulta la [guida all’installazione, all’aggiornamento e alla rimozione](INSTALL.md), in inglese. In Codex e Claude Code le nuove versioni si installano in background e diventano attive al riavvio.

**2. Lavora come al solito.** Il plugin è attivo per impostazione predefinita. Le immagini precedenti diventano segnaposto, mentre le nuove immagini e i riferimenti fissati vengono inviati per intero.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Il modello recupera l’originale per ID.** Quando serve rivedere un’immagine precedente, può recuperarla anche dopo la compattazione. Le immagini e la cronologia restano sul tuo computer.

<details>
<summary>Guarda come recuperare un’immagine originale</summary>

Per ridurre gli invii ripetuti delle immagini originali, CAM sostituisce gli screenshot, i fotogrammi chiave e le bozze dei turni precedenti con brevi identificativi. Anche dopo la compattazione del contesto, Codex e Claude Code possono recuperare gli originali che servono.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Prima dell’installazione ogni richiesta reinvia le immagini precedenti. Con il plugin resta il riferimento fissato, mentre le altre immagini diventano segnaposto. Il modello recupera l’originale quando gli serve." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Riprendere la revisione di un design in una nuova chat](docs/projects.md#review)

Hai caricato tre bozze della pagina di revisione in PNG, scelto la seconda e chiesto di ingrandire il titolo e rendere verde il pulsante. Hai già approvato il nuovo titolo. Apri una nuova chat principale e chiedi «Which version of the review page did we choose? What's left to change?» CAM recupera automaticamente la scelta e le modifiche in sospeso. Nella seconda bozza resta da colorare di verde il pulsante.

Usa lo stesso computer, la stessa cartella del progetto e lo stesso account e profilo in Codex, Claude Code o Gemini (Antigravity App). **Auto-select** e `handoff` sono attivi per impostazione predefinita. CAM riconosce alcune richieste in inglese e cinese.

Per [condividere la scelta e i commenti tra applicazioni](docs/projects.md#share-review), chi gestisce il progetto deve autorizzare ogni identità separatamente, compresi gli agenti Node.js che integrano l’[SDK di CAM](sdk/README.md#follow-a-design-review). La [libreria del progetto](docs/projects.md#library) conserva le versioni di immagini, audio, video, PDF e file di log. Alcuni client forniscono l’audio solo come allegato.

Il [passaggio automatico dei PNG](INSTALL.md#visual-handoff) è attivo per impostazione predefinita anche senza libreria tra Codex e Claude Code o tra Codex e Antigravity e può inviare la scelta e le immagini a un altro fornitore di modelli.

<a name="platforms"></a>

## Agenti supportati

Codex e Claude Code sono stati testati, e il pannello è disponibile in Codex e Claude Desktop. Anche WorkBuddy, Gemini CLI, DeepSeek Harness e Hermes Agent sono stati testati nell’uso reale con la selezione automatica. [Google Antigravity App](INSTALL.md#google-antigravity-app) supporta la selezione automatica delle immagini su Windows, macOS e Linux con il tuo account Google, senza chiave API. Per gli altri agenti la selezione automatica passa da adattatori ancora da provare nell’uso reale.

**Codex** può [riascoltare un audio della conversazione](INSTALL.md#conversation-audio). Con autorizzazioni separate per ciascun formato, Codex può [ascoltare i file WAV del progetto](INSTALL.md#project-wav-files) e tu puoi [confrontare le versioni di un video MP4](INSTALL.md#local-mp4-versions) nel pannello locale. **Claude Code** può consultare singole pagine di un PDF già letto.

In **Antigravity App**, Gemini mantiene l’accesso ai file MP3 e MP4 locali aperti con `read_file` per tutto il turno. Se fai un’altra domanda, CAM può sostituire i file compatibili con i rispettivi percorsi originali. Gemini può così riaprire solo il file che gli serve. Non spostare né rinominare gli originali. I file audio e video caricati direttamente restano invariati.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Per la configurazione consulta [INSTALL.md](INSTALL.md#other-agents). Se provi uno di questi adattatori, [raccontaci come è andata](https://github.com/chipfighter/context-attachment-manager/issues). Per integrare un altro agente, vedi [ADAPTERS.md](ADAPTERS.md).

## Il pannello per personaggi e luoghi

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="A sinistra ci sono le schede dei luoghi. A destra è aperta la scheda di Qinghe, con i riferimenti del personaggio e poi le inquadrature in strada." width="100%">
  </picture>
</p>

- **Sfoglia per categoria.** Le immagini sono raccolte in personaggi, luoghi, schermate e documenti. Una scheda personaggio mostra prima i suoi riferimenti, poi le inquadrature in cui appare, suddivise per luogo.
- **Cerca per dettaglio o commento.** Scrivi quello che ricordi, per esempio «notte di pioggia» o «il viso migliore».
- **Tieni visibile un riferimento.** Apri un’immagine e seleziona **Send every turn**.
- **Scegli tu le immagini.** Disattiva **Auto-select** e seleziona quelle da inviare con il prossimo messaggio.

In Codex apri **Context Assets** nel pannello laterale dell’attività. Nella scheda Code di Claude Desktop il pannello si apre da solo quando ci sono immagini. Per riaprirlo, digita `/cam`. Il plugin funziona anche a pannello chiuso.

## Come viene preservata la cache

Il servizio del modello può riutilizzare dalla cache l’inizio della conversazione finché resta identico. Quando cambia un punto precedente, il contenuto successivo viene elaborato di nuovo. Il plugin interviene il più tardi possibile nella conversazione.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Quattro modi di inviare la richiesta successiva. Con i segnaposto del plugin viene rielaborata solo la parte restante del turno precedente." width="100%">
</p>

Il segnaposto viene scritto nel turno successivo all’immagine e resta stabile. Quando il modello recupera un originale, lo aggiunge alla fine del turno corrente e lascia al suo posto il segnaposto precedente.

Dopo un turno con immagini, la parte restante di quel turno viene rielaborata una volta e il modello scrive una breve descrizione per ogni nuova immagine. Cambiare una vecchia selezione dal pannello fa rielaborare una volta il contenuto successivo.

## Risultati

Nel [confronto su lunghe sessioni multimodali reali di Codex](eval/codex-long-sessions.md), Codex nativo ha impiegato 21 richieste e 8 min 13 s per una revisione video, mentre CAM ha completato il lavoro in 5 richieste e 1 min 45 s (−75,6% di token in ingresso). In un’altra grande sessione diramata, la compattazione automatica di Codex nativo si è interrotta 5 volte senza risposta finale, mentre CAM ha concluso in ~126 s recuperando l’originale e due anteprime identici byte per byte. Su 3.773 risposte misurate nei due progetti, il tasso ponderato di hit della cache è stato del 97,71%. Vedi l’[indice delle valutazioni](eval/README.md) per dettagli e limiti.

<a name="faq"></a>

## Domande frequenti

<details>
<summary>Perché le chat lunghe con molte immagini diventano lente o falliscono con "request too large" (413)?</summary>

A ogni nuovo messaggio l’agente reinvia tutte le immagini precedenti: richieste e consumo di token crescono in fretta, fino a superare i limiti di dimensione (come `413 Payload Too Large`) o impedire l’invio.

</details>

<details>
<summary>Come rimuovere le vecchie immagini dal contesto senza rompere la prompt cache? Che differenza c’è rispetto a compattare o ridurre le immagini?</summary>

Compattare la chat o ridimensionare le immagini modifica la parte iniziale della conversazione, invalidando la prompt cache e costringendo a rielaborare quasi tutto. Il plugin sostituisce una sola volta ogni immagine precedente con un segnaposto fisso con ID; quando il modello recupera l’originale a piena risoluzione con `cam_view_image`, lo aggiunge alla fine del turno corrente lasciando in cache i turni precedenti.

</details>

<details>
<summary>Si possono ritrovare le immagini dopo la compattazione?</summary>

Sì. Ogni immagine ha un ID, per esempio `IMG-001`, e una nota con categoria, nome e personaggi. Il modello può usare l’ID per recuperare l’originale.

</details>

<details>
<summary>Gestisce le molte schermate di computer use e browser use?</summary>

Sì. Quando gli strumenti di computer use o browser use restituiscono decine di schermate nello stesso turno, le meno recenti diventano segnaposto a gruppi mentre le ultime restano complete, evitando il rapido gonfiamento di contesto e token. Il modello può recuperare qualsiasi schermata esatta tramite ID.

</details>

<details>
<summary>Riduce il consumo di token dei PDF e gestisce PDF grandi?</summary>

In Claude Code sì. Normalmente ogni PDF letto da Claude Code viene reinviato per intero a ogni messaggio successivo. Con **Auto-select** attivo, un PDF di un turno precedente riceve un segnaposto come `PDF-001` e il modello recupera solo le pagine necessarie per ID e numero (PDF testuali e scansioni). In Codex, le pagine convertite in immagini sono trattate come le altre immagini.

</details>

<details>
<summary>Dove finiscono le mie immagini? Un solo proxy locale serve più sessioni?</summary>

CAM lascia intatti gli originali e la cronologia sul tuo dispositivo. Se riprendi la revisione con un altro agente, il [passaggio automatico dei PNG](INSTALL.md#visual-handoff) può inviare i tuoi commenti e le immagini richieste a un altro fornitore di modelli. Gli agenti via proxy condividono un solo motore locale e server MCP (`cam_view_image`) con ID legati alla singola sessione, così le sessioni parallele non mescolano mai le immagini; DeepSeek Harness e Hermes Agent girano come plugin nativi nel proprio processo. Il controllo aggiornamenti su GitHub non invia dati personali e si disattiva dal pannello.

</details>

<details>
<summary>Serve il terminale? Il plugin è gratuito?</summary>

Puoi chiedere al tuo agente di installarlo o usare la pagina Plugins di Codex. Per l’installazione manuale consulta [INSTALL.md](INSTALL.md). Il plugin è gratuito e open source con licenza MIT.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Novità</a> · <a href="CONTRIBUTING.md">Come contribuire</a> · <a href="LICENSE">Licenza MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <b>Italiano</b> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
