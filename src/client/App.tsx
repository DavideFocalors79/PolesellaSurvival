import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiConfigPublic, GameState, GameSummary, NewGameRequest } from '../shared/types.ts';
import { api } from './api.ts';

type Dialog = 'new' | 'settings' | 'saves' | 'history' | null;
type WorldDocument = { id: string; name: string; pageCount: number; uploadedAt: string };

function StatBar({ label, value, kind }: { label: string; value: number; kind: 'health' | 'hunger' | 'thirst' }) {
  return (
    <div className={`stat stat-${kind}`}>
      <div className="stat-label"><span>{label}</span><strong>{value}<small>/100</small></strong></div>
      <div className="meter"><span style={{ width: `${value}%` }} /></div>
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const modal = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeHandler.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = [...(modal.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'
      ) ?? [])].filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyboard);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyboard);
      previousFocus?.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={modal} className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <header><div><span className="eyebrow">POLESELLA SURVIVAL</span><h2 id="modal-title">{title}</h2></div><button ref={closeButton} className="icon-button" onClick={onClose} aria-label="Chiudi">×</button></header>
        <div className="modal-content">{children}</div>
      </section>
    </div>
  );
}

function Setup({
  games,
  documents,
  onOpenGame,
  onNew,
  onOpenSettings,
  onOpenSaves
}: {
  games: GameSummary[];
  documents: WorldDocument[];
  onOpenGame: (id: string) => void;
  onNew: () => void;
  onOpenSettings: () => void;
  onOpenSaves: () => void;
}) {
  const latest = games[0];
  return (
    <main className="landing">
      <div className="landing-grid">
        <section className="landing-copy">
          <span className="eyebrow">RPG NARRATIVO PERSISTENTE</span>
          <h1>Il delta non racconta<br /><em>una sola storia.</em></h1>
          <p>Ogni scelta cambia relazioni, luoghi, pericoli e ricordi. Nessuna missione obbligatoria. Nessun mondo che dimentica ciò che hai fatto.</p>
          <div className="landing-actions">
            <button className="primary large" onClick={onNew}>Inizia una nuova vita <span>→</span></button>
            {latest && <button className="secondary large" onClick={() => onOpenGame(latest.id)}>Riprendi · turno {latest.turn}</button>}
          </div>
          <div className="feature-row">
            <span><b>01</b> AI narrativa</span>
            <span><b>02</b> Mondo persistente</span>
            <span><b>03</b> Salvataggi locali</span>
          </div>
        </section>
        <aside className="landing-card">
          <div className="river-lines" aria-hidden="true"><i /><i /><i /></div>
          <span className="card-kicker">STATO DEL MONDO</span>
          <h3>Le memorie sopravvivono.</h3>
          <dl>
            <div><dt>Partite salvate</dt><dd>{games.length.toString().padStart(2, '0')}</dd></div>
            <div><dt>Documenti del mondo</dt><dd>{documents.length.toString().padStart(2, '0')}</dd></div>
            <div><dt>Motore</dt><dd>Offline / API</dd></div>
          </dl>
          <button onClick={onOpenSettings}>Configura AI e PDF <span>↗</span></button>
          <button onClick={onOpenSaves}>Gestisci salvataggi <span>↗</span></button>
        </aside>
      </div>
    </main>
  );
}

function NewGameForm({
  documents,
  loading,
  onSubmit,
  onCancel
}: {
  documents: WorldDocument[];
  loading: boolean;
  onSubmit: (value: NewGameRequest) => void;
  onCancel: () => void;
}) {
  const [campaignName, setCampaignName] = useState('');
  const [characters, setCharacters] = useState([{ playerName: '', itemOne: '', itemTwo: '' }]);
  const [documentId, setDocumentId] = useState('');
  const valid = characters.every((character) => character.playerName.trim() && character.itemOne.trim() && character.itemTwo.trim());
  return (
    <form className="new-form" onSubmit={(event) => {
      event.preventDefault();
      onSubmit({
        playerName: characters[0].playerName,
        itemOne: characters[0].itemOne,
        itemTwo: characters[0].itemTwo,
        characters,
        campaignName: campaignName || undefined,
        worldDocumentId: documentId || undefined
      });
    }}>
      <p className="intro-text">Crea uno o più protagonisti. Una sola persona controlla tutti i personaggi, uno alla volta: dopo ogni scelta il turno passa al protagonista successivo. Le storie partono in luoghi diversi, ma condividono fatti ed eventi del mondo.</p>
      {characters.length > 1 && <label>Nome della campagna<input value={campaignName} onChange={(event) => setCampaignName(event.target.value)} maxLength={80} placeholder="Es. Voci lungo il Delta" /></label>}
      <div className="character-builder">
        {characters.map((character, index) => <section className="character-seed" key={index}>
          <header><span>PROTAGONISTA {String(index + 1).padStart(2, '0')}</span>{characters.length > 1 && <button type="button" className="text-button danger" onClick={() => setCharacters(characters.filter((_, candidate) => candidate !== index))}>Rimuovi</button>}</header>
          <label>Nome del personaggio<input autoFocus={index === 0} value={character.playerName} onChange={(event) => setCharacters(characters.map((value, candidate) => candidate === index ? { ...value, playerName: event.target.value } : value))} minLength={2} maxLength={60} placeholder="Es. Ada Ferri" required /></label>
          <div className="items-grid">
            <label><span>OGGETTO 01</span><input value={character.itemOne} onChange={(event) => setCharacters(characters.map((value, candidate) => candidate === index ? { ...value, itemOne: event.target.value } : value))} maxLength={120} placeholder="Una bussola..." required /></label>
            <label><span>OGGETTO 02</span><input value={character.itemTwo} onChange={(event) => setCharacters(characters.map((value, candidate) => candidate === index ? { ...value, itemTwo: event.target.value } : value))} maxLength={120} placeholder="Un vecchio computer..." required /></label>
          </div>
        </section>)}
      </div>
      {characters.length < 6 && <button type="button" className="add-character" onClick={() => setCharacters([...characters, { playerName: '', itemOne: '', itemTwo: '' }])}>+ Aggiungi un altro protagonista</button>}
      <label>Fonte del mondo
        <select value={documentId} onChange={(event) => setDocumentId(event.target.value)}>
          <option value="">Mondo emergente di Polesella</option>
          {documents.map((document) => <option key={document.id} value={document.id}>{document.name} ({document.pageCount} pagine)</option>)}
        </select>
      </label>
      <div className="notice"><b>Non serve un catalogo.</b> Scrivi qualsiasi oggetto. Potere, capacità e quantità saranno bilanciati rispetto al mondo selezionato.</div>
      <div className="form-actions">
        <button type="button" className="text-button" onClick={onCancel}>Annulla</button>
        <button className="primary" disabled={loading || !valid}>
          {loading ? 'Il mondo sta prendendo forma…' : 'Entra nella storia'}
        </button>
      </div>
    </form>
  );
}

function CharacterPanel({ game }: { game: GameState }) {
  return (
    <aside className="character-panel">
      <div className={`portrait ${game.status === 'dead' ? 'dead' : ''}`}><span>{game.playerName.slice(0, 1).toUpperCase()}</span><i /></div>
      <span className="eyebrow">SOPRAVVISSUTO</span>
      <h2>{game.playerName}</h2>
      <p className="location">◎ {game.location}</p>
      <div className="stats">
        <StatBar label="Vita" value={game.stats.health} kind="health" />
        <StatBar label="Fame" value={game.stats.hunger} kind="hunger" />
        <StatBar label="Sete" value={game.stats.thirst} kind="thirst" />
      </div>
      <div className="panel-heading"><span>Inventario</span><small>{game.inventory.length}/40</small></div>
      <div className="inventory">
        {game.inventory.map((item) => (
          <details className="inventory-item" key={item.id}>
            <summary><span className="item-mark">◆</span><span><b>{item.name}</b><small>{item.quantity} · {item.condition}% condizione</small></span><i>+</i></summary>
            <div className="item-details">
              <p>{item.description}</p><dl><div><dt>Uso</dt><dd>{item.function}</dd></div>{item.special && <div><dt>Speciale</dt><dd>{item.special}</dd></div>}<div><dt>Limite</dt><dd>{item.limitation || 'Nessuno noto'}</dd></div></dl>
            </div>
          </details>
        ))}
      </div>
    </aside>
  );
}

function GameView({
  game,
  campaignMembers,
  busy,
  onChoice,
  onHistory,
  onSettings,
  onSaves,
  onSave,
  onNew
}: {
  game: GameState;
  campaignMembers: GameSummary[];
  busy: boolean;
  onChoice: (id: number) => void;
  onHistory: () => void;
  onSettings: () => void;
  onSaves: () => void;
  onSave: () => void;
  onNew: () => void;
}) {
  const latest = game.history.at(-1);
  const storyEnd = useRef<HTMLDivElement>(null);
  useEffect(() => {
    storyEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [game.turn]);
  return (
    <div className="game-layout">
      <CharacterPanel game={game} />
      <main className="story-area">
        <header className="game-header">
          <button className="brand compact" onClick={onNew}><span className="brand-mark">P</span><span>POLESELLA<small>SURVIVAL</small></span></button>
          <div className="header-actions">
            <span className="turn-counter">TURNO <b>{game.turn.toString().padStart(3, '0')}</b></span>
            <button onClick={onHistory} aria-label="Apri la cronologia"><span className="action-label">Cronologia</span><span className="action-short" aria-hidden="true">Storia</span></button>
            <button onClick={onSaves} aria-label="Apri le partite salvate"><span className="action-label">Partite</span><span className="action-short" aria-hidden="true">Partite</span></button>
            <button onClick={onSave} aria-label="Salva la partita"><span className="action-label">Salva</span><span className="action-short" aria-hidden="true">Salva</span></button>
            <button onClick={onSettings} aria-label="Apri le impostazioni"><span className="action-label">Impostazioni</span><span className="action-short" aria-hidden="true">AI</span></button>
          </div>
        </header>
        {campaignMembers.length > 1 && <div className="turn-order" aria-label="Ordine dei protagonisti">
          <span>{game.campaignName || 'Campagna'}</span>
          {campaignMembers.map((member) => <i key={member.id} className={`${member.id === game.id ? 'active' : ''} ${member.status === 'dead' ? 'dead' : ''}`}>{member.playerName}</i>)}
          <b>Turno attuale: {game.playerName}</b>
        </div>}
        <div className="chapter-label"><span>CAPITOLO {Math.floor((game.turn - 1) / 5) + 1}</span><i /><span>{game.location}</span></div>
        <article className="narrative">
          <div className="scene-meta"><span>MEMORIA DEL TURNO {game.turn}</span><span className="live-dot">MONDO ATTIVO</span></div>
          <h1>{game.turn === 1 ? 'Il primo confine' : 'Ciò che resta delle scelte'}</h1>
          {latest?.narrative.split('\n\n').map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          {latest?.consequences && <blockquote><span>CONSEGUENZE</span>{latest.consequences}</blockquote>}
          <div ref={storyEnd} />
        </article>
        {game.status === 'dead' ? (
          <section className="death-card"><span>STORIA CONCLUSA</span><h2>{game.playerName} non è sopravvissuto.</h2><p>{game.deathCause}</p><button className="primary" onClick={onNew}>Inizia un'altra storia</button></section>
        ) : (
          <section className="choices-section">
            <div className="choices-heading"><div><span className="eyebrow">QUAL È LA TUA SCELTA?</span><h2>Il mondo aspetta.</h2></div><p>Ogni azione ha un costo.<br />Ogni incontro lascia una memoria.</p></div>
            <div className="choices-grid">
              {game.choices.map((choice) => (
                <button className={`choice choice-${choice.id}`} key={choice.id} disabled={busy} onClick={() => onChoice(choice.id)}>
                  <span className="choice-number">{choice.id.toString().padStart(2, '0')}</span>
                  <span className="choice-copy"><b>{choice.title}</b><small>{choice.description}</small><em>{choice.tone}</em></span>
                  <span className="choice-arrow">↗</span>
                </button>
              ))}
            </div>
            {busy && <div className="processing"><i /> Il mondo reagisce alla tua decisione…</div>}
          </section>
        )}
      </main>
    </div>
  );
}

function SettingsContent({
  documents,
  config,
  refresh,
  notify
}: {
  documents: WorldDocument[];
  config: AiConfigPublic | null;
  refresh: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
}) {
  const [provider, setProvider] = useState(config?.provider || 'openai');
  const [baseUrl, setBaseUrl] = useState(config?.baseUrl || 'https://api.openai.com/v1');
  const [model, setModel] = useState(config?.model || 'gpt-4.1-mini');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [verified, setVerified] = useState<boolean | null>(null);
  function changeProvider(value: AiConfigPublic['provider']) {
    setVerified(null);
    setProvider(value);
    if (value === 'gemini') {
      setBaseUrl('https://generativelanguage.googleapis.com/v1beta');
      setModel('gemini-2.5-flash');
    } else if (value === 'openai') {
      setBaseUrl('https://api.openai.com/v1');
      setModel('gpt-4.1-mini');
    }
  }
  async function save() {
    setBusy(true);
    try {
      const next = await api.saveConfig({ provider, baseUrl, model, apiKey: apiKey || '__KEEP__' });
      await refresh();
      setApiKey('');
      if (!next.configured) {
        setVerified(null);
        notify('Modalità narrativa locale attiva. Non servono chiave API o PDF.');
        return;
      }
      const verifiedModel = await api.testAiConnection();
      setModel(verifiedModel);
      await refresh();
      setVerified(true);
      notify(`Connessione AI verificata · modello ${verifiedModel}`);
    } catch (error) {
      setVerified(false);
      notify((error as Error).message, true);
    } finally { setBusy(false); }
  }
  async function verify() {
    await save();
  }
  async function useLocalMode() {
    setBusy(true);
    try {
      await api.saveConfig({ apiKey: '' });
      await refresh();
      setApiKey('');
      setVerified(null);
      notify('Modalità narrativa locale attiva. Non servono chiave API o PDF.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally { setBusy(false); }
  }
  async function upload(file: File) {
    setUploading(true);
    try { await api.uploadDocument(file); await refresh(); notify('PDF indicizzato e pronto come fonte del mondo'); }
    catch (error) { notify((error as Error).message, true); } finally { setUploading(false); }
  }
  return (
    <div className="settings">
      <section className="settings-section">
        <div className="section-title"><span>01</span><div><h3>Motore narrativo</h3><p>La chiave è conservata solo nella memoria locale di questo browser.</p></div></div>
        <div className={`connection-state ${verified === true ? 'connected' : config?.configured ? 'pending' : ''}`}><i />{verified === true && config?.configured ? `Connessione verificata · ${config.keyHint}` : config?.configured ? `AI configurata, verifica richiesta · ${config.keyHint}` : 'Modalità procedurale locale attiva · nessun PDF necessario'}</div>
        <div className="form-grid">
          <label>Provider<select value={provider} onChange={(event) => changeProvider(event.target.value as AiConfigPublic['provider'])}><option value="openai">OpenAI</option><option value="gemini">Google Gemini</option><option value="compatible">API compatibile OpenAI</option></select></label>
          <label>Modello<input value={model} onChange={(event) => { setModel(event.target.value); setVerified(null); }} /></label>
          <label className="full">URL base<input value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setVerified(null); }} /></label>
          <label className="full">Chiave API<input type="password" value={apiKey} onChange={(event) => { setApiKey(event.target.value); setVerified(null); }} placeholder={config?.configured ? 'Lascia vuoto per mantenere la chiave attuale' : provider === 'gemini' ? 'AIza...' : 'sk-...'} /></label>
        </div>
        <div className="settings-actions">
          <button className="primary" disabled={busy || !model || !baseUrl} onClick={save}>Salva e verifica</button>
          {config?.configured && <button className="secondary" disabled={busy} onClick={verify}>Verifica connessione</button>}
          {config?.configured && <button className="text-button danger" disabled={busy} onClick={useLocalMode}>Usa modalità locale</button>}
        </div>
        <p className="field-note warning-note"><b>Avviso per GitHub Pages:</b> il codice viene eseguito nel browser. Usa una chiave personale non condivisa, revocabile e con un limite di spesa. Per Gemini puoi anche applicare restrizioni della chiave API nel Google AI Studio. La chiave non è protetta da un server: non pubblicarla nel repository.</p>
      </section>
      <section className="settings-section">
        <div className="section-title"><span>02</span><div><h3>Contesto del mondo</h3><p>Il testo estratto dal PDF è inviato alla AI a ogni turno.</p></div></div>
        <label className={`drop-zone ${uploading ? 'loading' : ''}`} aria-busy={uploading}>
          <input disabled={busy || uploading} type="file" accept=".pdf,application/pdf,application/x-pdf" onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (file) void upload(file);
            input.value = '';
          }} />
          <b>{uploading ? 'Indicizzazione del PDF in corso…' : 'Carica il documento del mondo'}</b><span>{uploading ? 'Non chiudere questa finestra' : 'PDF con testo selezionabile · massimo 20 MB · tocca qui per scegliere il file'}</span>
        </label>
        <div className="document-list">{documents.map((document) => (
          <div key={document.id}><span className="pdf-icon">PDF</span><span><b>{document.name}</b><small>{document.pageCount} pagine · {new Date(document.uploadedAt).toLocaleDateString('it-IT')}</small></span><button className="text-button danger" onClick={async () => { await api.deleteDocument(document.id); await refresh(); }}>Rimuovi</button></div>
        ))}{documents.length === 0 && <p className="empty-state">Nessun documento caricato. Puoi comunque giocare nel mondo emergente.</p>}</div>
      </section>
    </div>
  );
}

function SavesContent({ games, openGame, refresh, notify }: { games: GameSummary[]; openGame: (id: string) => void; refresh: () => Promise<void>; notify: (message: string, error?: boolean) => void }) {
  return (
    <div className="saves-list">
      <label className="import-zone">Importa un salvataggio JSON<input type="file" accept="application/json,.json" onChange={async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        try { const imported = await api.importGame(JSON.parse(await file.text())); await refresh(); openGame(imported.id); notify('Salvataggio importato'); }
        catch (error) { notify((error as Error).message, true); }
      }} /></label>
      {games.map((game) => <div className="save-row" key={game.id}>
        <span className={`save-status ${game.status}`} />
        <button className="save-main" onClick={() => openGame(game.id)}><b>{game.playerName}</b><span>{game.location}</span><small>Turno {game.turn} · {new Date(game.updatedAt).toLocaleString('it-IT')} · {game.status === 'dead' ? 'conclusa' : 'attiva'}</small></button>
        <button className="text-button" onClick={() => api.exportGame(game.id, game.playerName, game.turn).catch((error) => notify(error.message, true))}>Esporta</button>
        <button className="icon-button muted" title="Elimina" onClick={async () => {
          if (!confirm(`Eliminare la partita di ${game.playerName}?`)) return;
          await api.deleteGame(game.id); await refresh();
        }}>×</button>
      </div>)}
      {games.length === 0 && <p className="empty-state">Non ci sono ancora partite salvate.</p>}
    </div>
  );
}

export default function App() {
  const [game, setGame] = useState<GameState | null>(null);
  const [games, setGames] = useState<GameSummary[]>([]);
  const [documents, setDocuments] = useState<WorldDocument[]>([]);
  const [config, setConfig] = useState<AiConfigPublic | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);

  const refresh = useCallback(async () => {
    const [savedGames, docs, ai] = await Promise.all([api.games(), api.documents(), api.config()]);
    setGames(savedGames); setDocuments(docs); setConfig(ai);
  }, []);
  const notify = useCallback((message: string, error = false) => {
    setToast({ message, error });
    window.setTimeout(() => setToast(null), 4500);
  }, []);
  const openGame = useCallback(async (id: string) => {
    setBusy(true);
    try { setGame(await api.game(id)); localStorage.setItem('polesella.activeGame', id); setDialog(null); }
    catch (error) { notify((error as Error).message, true); } finally { setBusy(false); }
  }, [notify]);

  useEffect(() => {
    refresh().catch((error) => notify(error.message, true));
    const active = localStorage.getItem('polesella.activeGame');
    if (active) openGame(active);
  }, [refresh, notify, openGame]);

  async function create(value: NewGameRequest) {
    setBusy(true);
    try { const next = await api.createGame(value); setGame(next); localStorage.setItem('polesella.activeGame', next.id); setDialog(null); await refresh(); }
    catch (error) { notify((error as Error).message, true); } finally { setBusy(false); }
  }
  async function choose(id: number) {
    if (!game) return;
    setBusy(true);
    try {
      const next = await api.turn(game.id, id);
      if (next.id !== game.id) notify(`Turno concluso. Passa a ${next.playerName}.`);
      localStorage.setItem('polesella.activeGame', next.id);
      setGame(next);
      await refresh();
    }
    catch (error) { notify((error as Error).message, true); } finally { setBusy(false); }
  }
  async function save() {
    if (!game) return;
    try { setGame(await api.manualSave(game.id)); await refresh(); notify('Partita salvata localmente'); }
    catch (error) { notify((error as Error).message, true); }
  }

  return (
    <div className="app-shell">
      {!game ? (
        <>
          <header className="site-header">
            <button className="brand" onClick={() => setGame(null)}><span className="brand-mark">P</span><span>POLESELLA<small>SURVIVAL</small></span></button>
            <nav aria-label="Navigazione principale">
              <button onClick={() => setDialog('saves')} aria-label="Apri le partite salvate"><span className="nav-label">Partite salvate</span><span className="nav-short" aria-hidden="true">Partite</span></button>
              <button onClick={() => setDialog('settings')} aria-label="Configura AI e mondo"><span className="nav-label">AI & mondo</span><span className="nav-short" aria-hidden="true">AI</span></button>
              <button className="primary" onClick={() => setDialog('new')}>Nuova partita</button>
            </nav>
          </header>
          <Setup games={games} documents={documents} onOpenGame={openGame} onNew={() => setDialog('new')} onOpenSettings={() => setDialog('settings')} onOpenSaves={() => setDialog('saves')} />
        </>
      ) : (
        <GameView
          game={game}
          campaignMembers={(game.campaignCharacterIds || [game.id]).map((id) => games.find((entry) => entry.id === id)).filter((entry): entry is GameSummary => Boolean(entry))}
          busy={busy}
          onChoice={choose}
          onHistory={() => setDialog('history')}
          onSettings={() => setDialog('settings')}
          onSaves={() => setDialog('saves')}
          onSave={save}
          onNew={() => { setGame(null); localStorage.removeItem('polesella.activeGame'); setDialog(null); }}
        />
      )}
      {dialog === 'new' && <Modal title="Crea il tuo sopravvissuto" onClose={() => !busy && setDialog(null)}><NewGameForm documents={documents} loading={busy} onSubmit={create} onCancel={() => setDialog(null)} /></Modal>}
      {dialog === 'settings' && <Modal title="Impostazioni del mondo" onClose={() => !busy && setDialog(null)}><SettingsContent documents={documents} config={config} refresh={refresh} notify={notify} /></Modal>}
      {dialog === 'saves' && <Modal title="Archivio delle partite" onClose={() => setDialog(null)}><SavesContent games={games} openGame={openGame} refresh={refresh} notify={notify} /></Modal>}
      {dialog === 'history' && game && <Modal title="Cronologia permanente" onClose={() => setDialog(null)}>
        <div className="timeline">{[...game.history].reverse().map((entry) => <article key={`${entry.turn}-${entry.createdAt}`}>
          <span className="timeline-number">{entry.turn.toString().padStart(2, '0')}</span><div><header><h3>{entry.choice ? `Hai scelto: ${entry.choice}` : 'Inizio della storia'}</h3><time>{new Date(entry.createdAt).toLocaleString('it-IT')}</time></header><p>{entry.narrative}</p>{entry.consequences && <blockquote>{entry.consequences}</blockquote>}</div>
        </article>)}</div>
      </Modal>}
      {toast && <div className={`toast ${toast.error ? 'error' : ''}`}><span>{toast.error ? '!' : '✓'}</span>{toast.message}</div>}
      {busy && !game && <div className="global-progress"><i /></div>}
    </div>
  );
}
