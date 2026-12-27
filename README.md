# Polesella Survival

RPG narrativo single-player per browser. Una persona controlla fino a sei protagonisti a turni alternati: ciascuno conserva storia, inventario, statistiche e luogo propri, mentre gli eventi del mondo possono intrecciarsi.

## GitHub Pages

Il progetto è completamente statico: partite e PDF sono conservati in IndexedDB nel browser e non richiedono un server locale. Il workflow [.github/workflows/pages.yml](.github/workflows/pages.yml) compila e pubblica `dist/client`.

1. Pubblica il repository su GitHub.
2. In **Settings > Pages** seleziona **GitHub Actions**.
3. Esegui un push su `main` o `master`, oppure avvia manualmente il workflow.

## Sicurezza della chiave API

La chiave API è salvata soltanto nel `localStorage` del browser e viene inviata direttamente al provider configurato.

Su GitHub Pages il codice esegue le chiamate dal dispositivo, quindi la chiave **non è protetta da un server**. Usa una chiave personale non condivisa, revocabile e con limite di spesa. Non inserirla nel repository, nei workflow o in una variabile pubblica. Per mantenerla realmente segreta occorre una funzione serverless o un backend proxy.

## Requisiti

- Un browser moderno con IndexedDB
- Node.js 22+ per sviluppo
- Chiave Google Gemini, OpenAI o OpenAI-compatible opzionale

Senza chiave è attiva la modalità narrativa procedurale locale.

## Avvio su Windows

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Lo script usa Node.js disponibile oppure prepara un runtime portatile e apre Vite su `http://127.0.0.1:5173`.

## Sviluppo

```powershell
npm install
npm run dev
```

Build statica:

```powershell
npm run build:pages
```

L'output pubblicabile è `dist/client`.

## Configurare AI e PDF

1. Apri **Impostazioni > Motore narrativo**.
2. Seleziona Google Gemini, OpenAI o un provider compatibile.
3. Inserisci URL base, modello e chiave API.
4. Carica facoltativamente un PDF con testo selezionabile, massimo 20 MB.
5. La fonte PDF viene estratta con PDF.js direttamente nel browser.

Google Gemini usa di default `https://generativelanguage.googleapis.com/v1beta` e il modello `gemini-2.5-flash`; la chiave va generata in Google AI Studio. Per OpenAI-compatible il provider deve permettere chiamate browser/CORS verso `/chat/completions`. Tutti i provider devono supportare una risposta JSON.

## Campagne e turni

Durante la nuova partita si possono aggiungere fino a sei protagonisti. A ogni personaggio vanno assegnati esattamente due oggetti liberamente descritti. Dopo una scelta:

1. il motore applica le modifiche validate;
2. il turno viene salvato in IndexedDB;
3. il controllo passa al successivo protagonista vivo;
4. fatti ed eventi condivisi vengono sincronizzati;
5. inventario, statistiche, luogo e cronologia restano distinti.

## Salvataggi

- Autosalvataggio dopo ogni turno
- Salvataggio manuale
- Caricamento, eliminazione, importazione ed esportazione di campagne JSON
- Dati locali in IndexedDB

Svuotare i dati del sito elimina partite, PDF e configurazione; esporta le campagne se vuoi conservarne copie esterne.

## Architettura

- `src/client`: interfaccia React responsive
- `src/client/static/idb.ts`: persistenza IndexedDB
- `src/client/static/engine.ts`: validazione e applicazione dello stato
- `src/client/static/narrator.ts`: prompt AI e validazione JSON con Zod
- `src/client/static/api.ts`: API browser e rotazione dei protagonisti
- `src/shared`: contratti condivisi

Il modello propone conseguenze ma non modifica direttamente lo storage. Il motore limita le statistiche, valida inventario e mondo, protegge i personaggi morti e determina la morte prima del salvataggio.

## Verifica

```powershell
npm test
npm run check
npm run build:pages
```
