import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { AiConfigPublic, GameState, GameSummary, NewGameRequest, SaveExport } from '../../shared/types.ts';
import { allDocuments, allGames, documentValue, gameValue, removeDocumentValue, removeGameValue, saveDocumentValue, saveGameValue } from './idb.ts';
import { applyTurn, createCampaignStates } from './engine.ts';
import { aiPublicConfig, narrateTurn, saveAiConfig, startingItems, testAiConnection } from './narrator.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
type WorldDocument = { id: string; name: string; text: string; pageCount: number; uploadedAt: string };

export function isLikelyPdf(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf'
    || file.type === 'application/x-pdf'
    || file.name.trim().toLowerCase().endsWith('.pdf');
}

async function campaign(game: GameState): Promise<GameState[]> {
  const values = await allGames<GameState>();
  return game.campaignId ? values.filter((entry) => entry.campaignId === game.campaignId) : [game];
}

async function initialize(game: GameState): Promise<GameState> {
  const companions = await campaign(game);
  const document = game.worldDocumentId ? await documentValue<WorldDocument>(game.worldDocumentId) : undefined;
  const proposal = await narrateTurn(game, document?.text || '', companions, null);
  const ready = applyTurn(game, proposal);
  await saveGameValue(ready);
  return ready;
}

export const staticApi = {
  config: async () => aiPublicConfig(),
  saveConfig: async (value: Partial<AiConfigPublic> & { apiKey?: string }) => saveAiConfig(value),
  testAiConnection,
  documents: async () => (await allDocuments<WorldDocument>()).map(({ id, name, pageCount, uploadedAt }) => ({ id, name, pageCount, uploadedAt })),
  uploadDocument: async (file: File) => {
    if (file.size > 20 * 1024 * 1024) throw new Error('Il PDF supera il limite di 20 MB. Prova a ridurlo o a caricarne una copia più leggera.');
    if (!isLikelyPdf(file)) throw new Error('Il file selezionato non è un PDF. Scegli il documento originale dal telefono, non una anteprima o uno screenshot.');
    const buffer = await file.arrayBuffer();
    const signature = new TextDecoder('latin1').decode(buffer.slice(0, 1024));
    if (!signature.includes('%PDF-')) throw new Error('Il file ha estensione PDF ma non contiene un documento PDF valido.');
    const pdf = await pdfjs.getDocument({ data: buffer }).promise;
    const pages: string[] = [];
    for (let index = 1; index <= pdf.numPages; index += 1) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => 'str' in item ? item.str : '').join(' '));
    }
    const text = pages.join('\n\n').slice(0, 500_000);
    if (text.trim().length < 20) throw new Error('Il PDF non contiene testo selezionabile. Esporta una copia “con testo” o usa la modalità locale.');
    const value: WorldDocument = { id: crypto.randomUUID(), name: file.name, text, pageCount: pdf.numPages, uploadedAt: new Date().toISOString() };
    await saveDocumentValue(value);
    return { id: value.id, name: value.name, pageCount: value.pageCount };
  },
  deleteDocument: async (id: string) => removeDocumentValue(id),
  games: async (): Promise<GameSummary[]> => {
    const values = await allGames<GameState>();
    return values.map((value) => ({
      id: value.id, playerName: value.playerName, turn: value.turn, status: value.status,
      location: value.location, updatedAt: value.updatedAt, campaignId: value.campaignId,
      campaignName: value.campaignName,
      characterCount: values.filter((entry) => entry.campaignId === value.campaignId).length
    })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  game: async (id: string) => {
    const value = await gameValue<GameState>(id);
    if (!value) throw new Error('Partita non trovata');
    return value;
  },
  createGame: async (request: NewGameRequest) => {
    const values = createCampaignStates(request);
    const document = request.worldDocumentId ? await documentValue<WorldDocument>(request.worldDocumentId) : undefined;
    try {
      for (const value of values) {
        const balanced = await startingItems([value.inventory[0].name, value.inventory[1].name], document?.text || '');
        value.inventory = balanced;
        await saveGameValue(value);
      }
      return await initialize(values[0]);
    } catch (error) {
      await Promise.all(values.map((value) => removeGameValue(value.id)));
      throw error;
    }
  },
  turn: async (id: string, choiceId: number) => {
    const current = await gameValue<GameState>(id);
    if (!current) throw new Error('Partita non trovata');
    if (current.status === 'dead') throw new Error('Il protagonista è morto. Inizia una nuova campagna.');
    const choice = current.choices.find((entry) => entry.id === choiceId);
    if (!choice) throw new Error('Scelta non valida');
    const companions = await campaign(current);
    const sharedEvents = companions.flatMap((entry) => entry.world.events).slice(-80);
    const sharedFacts = [...new Set(companions.flatMap((entry) => entry.world.facts))].slice(-150);
    current.world.events = sharedEvents;
    current.world.facts = sharedFacts;
    const document = current.worldDocumentId ? await documentValue<WorldDocument>(current.worldDocumentId) : undefined;
    const proposal = await narrateTurn(current, document?.text || '', companions, choiceId);
    const updated = applyTurn(current, proposal);
    updated.history.at(-1)!.choice = `${choice.id}. ${choice.title}`;
    await saveGameValue(updated);
    const ids = updated.campaignCharacterIds || [updated.id];
    const candidates = await Promise.all(ids.map((entry) => gameValue<GameState>(entry)));
    const active = candidates.filter((entry): entry is GameState => Boolean(entry));
    const currentIndex = Math.max(0, ids.indexOf(updated.id));
    let next: GameState | undefined;
    for (let offset = 1; offset <= active.length; offset += 1) {
      const candidate = active[(currentIndex + offset) % active.length];
      if (candidate?.status === 'active') { next = candidate; break; }
    }
    next ??= updated;
    if (next.id !== updated.id) {
      next.world.events = [...new Map([...next.world.events, ...updated.world.events].map((event) => [event.id, event])).values()].slice(-300);
      next.world.facts = [...new Set([...next.world.facts, ...updated.world.facts])].slice(-150);
      next.campaignActiveIndex = ids.indexOf(next.id);
      await saveGameValue(next);
      if (next.turn === 0) return initialize(next);
    }
    return next;
  },
  manualSave: async (id: string) => {
    const value = await gameValue<GameState>(id);
    if (!value) throw new Error('Partita non trovata');
    value.updatedAt = new Date().toISOString();
    await saveGameValue(value);
    return value;
  },
  deleteGame: async (id: string) => {
    const value = await gameValue<GameState>(id);
    if (value?.campaignId) {
      const members = (await allGames<GameState>()).filter((entry) => entry.campaignId === value.campaignId);
      await Promise.all(members.map((entry) => removeGameValue(entry.id)));
    } else await removeGameValue(id);
  },
  exportGame: async (id: string, playerName: string, turn: number) => {
    const game = await gameValue<GameState>(id);
    if (!game) throw new Error('Partita non trovata');
    const bundle: SaveExport = { format: 'polesella-save', exportedAt: new Date().toISOString(), game, campaignGames: await campaign(game) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `polesella-${playerName}-${turn}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  },
  importGame: async (save: SaveExport) => {
    if (save.format !== 'polesella-save' || !save.game) throw new Error('File di salvataggio non valido');
    const values = save.campaignGames?.length ? save.campaignGames : [save.game];
    for (const game of values) await saveGameValue(game);
    return save.game;
  }
};
