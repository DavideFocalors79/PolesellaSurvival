import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  GameState,
  NewGameRequest,
  SaveExport,
  AiTurnResult,
  InventoryItem
} from '../shared/types.ts';
import { localDatabase } from './database.ts';
import { analyzeStartingItems, generateTurn } from './ai.ts';

const requestSchema = z.object({
  playerName: z.string().trim().min(2).max(60),
  itemOne: z.string().trim().min(1).max(120),
  itemTwo: z.string().trim().min(1).max(120),
  worldDocumentId: z.string().uuid().optional()
});

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Math.round(value)));

function normalizeId(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function mergeById<T extends { id: string }>(existing: T[], proposed: T[], preserveDead = false): T[] {
  const map = new Map(existing.map((entry) => [entry.id, entry]));
  for (const candidate of proposed) {
    const current = map.get(candidate.id);
    if (
      preserveDead &&
      current &&
      'status' in current &&
      current.status === 'dead' &&
      'status' in candidate &&
      candidate.status !== 'dead'
    ) {
      continue;
    }
    map.set(candidate.id, { ...(current ?? {}), ...candidate });
  }
  return [...map.values()].slice(-200);
}

function applyInventory(existing: InventoryItem[], proposed: AiTurnResult['inventory']): InventoryItem[] {
  const inventory = new Map(existing.map((item) => [item.id, { ...item }]));
  for (const change of proposed.slice(0, 12)) {
    if (change.action === 'add') {
      if (inventory.size >= 40 && !inventory.has(change.id)) throw new Error('Inventario pieno: la proposta AI non è applicabile');
      const safeQuantity = clamp(change.quantity, 1, 20);
      const previous = inventory.get(change.id);
      inventory.set(change.id, {
        ...change,
        quantity: previous ? Math.min(20, previous.quantity + safeQuantity) : safeQuantity,
        condition: clamp(change.condition, 0, 100),
        name: change.name.slice(0, 80)
      });
    } else {
      const current = inventory.get(change.id);
      if (!current) throw new Error(`L’AI ha cercato di modificare un oggetto inesistente (${change.name})`);
      if (change.action === 'remove') {
        const nextQuantity = current.quantity - clamp(change.quantity, 1, 20);
        if (nextQuantity > 0) current.quantity = nextQuantity;
        else inventory.delete(change.id);
      } else {
        inventory.set(change.id, {
          ...current,
          ...change,
          quantity: clamp(change.quantity, 1, 20),
          condition: clamp(change.condition, 0, 100)
        });
      }
    }
  }
  return [...inventory.values()];
}

export function applyTurn(state: GameState, proposal: AiTurnResult): GameState {
  const next: GameState = structuredClone(state);
  next.turn += 1;

  const healthDelta = clamp(proposal.healthDelta, -30, 20);
  const hungerDelta = clamp(proposal.hungerDelta, -20, 25);
  const thirstDelta = clamp(proposal.thirstDelta, -20, 30);
  next.stats.health = clamp(next.stats.health + healthDelta, 0, 100);
  next.stats.hunger = clamp(next.stats.hunger + hungerDelta, 0, 100);
  next.stats.thirst = clamp(next.stats.thirst + thirstDelta, 0, 100);

  const deprivation = (next.stats.hunger >= 85 ? 5 : next.stats.hunger >= 70 ? 2 : 0)
    + (next.stats.thirst >= 90 ? 8 : next.stats.thirst >= 75 ? 3 : 0);
  if (deprivation) next.stats.health = clamp(next.stats.health - deprivation, 0, 100);
  next.inventory = applyInventory(next.inventory, proposal.inventory);
  next.location = proposal.location.trim().slice(0, 100) || next.location;

  next.world.locations = mergeById(next.world.locations, proposal.locations).slice(-120);
  next.world.characters = mergeById(next.world.characters, proposal.characters, true).slice(-150);
  for (const [characterId, value] of Object.entries(proposal.relationships)) {
    next.world.relationships[characterId] = clamp(value, -100, 100);
  }
  next.world.quests = mergeById(next.world.quests, proposal.quests).slice(-80);
  next.world.facts = [...new Set([...next.world.facts, ...proposal.facts.map((fact) => fact.trim())])].slice(-150);
  next.world.events.push(...proposal.events.map((event) => ({
    ...event,
    id: randomUUID(),
    turn: next.turn
  })));
  next.world.events = next.world.events.slice(-300);

  next.summary = proposal.summary.slice(0, 1500);
  next.choices = proposal.choices.slice(0, 4).map((choice, index) => ({ ...choice, id: index + 1 }));
  next.history.push({
    turn: next.turn,
    narrative: proposal.narrative,
    choice: null,
    consequences: proposal.consequences,
    createdAt: new Date().toISOString()
  });
  next.history = next.history.slice(-500);

  if (next.stats.health <= 0) {
    next.status = 'dead';
    next.choices = [];
    next.deathCause = next.stats.thirst >= 100
      ? 'disidratazione'
      : next.stats.hunger >= 100
        ? 'denutrizione'
        : proposal.consequences || 'conseguenze fatali delle ultime decisioni';
    next.summary = `${next.summary} La partita termina con la morte di ${next.playerName} per ${next.deathCause}.`;
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

export async function createGame(input: NewGameRequest): Promise<GameState> {
  const parsed = requestSchema.parse(input);
  const worldContext = parsed.worldDocumentId ? localDatabase.getDocument(parsed.worldDocumentId) : '';
  const items = await analyzeStartingItems([parsed.itemOne, parsed.itemTwo], worldContext);
  const now = new Date().toISOString();
  const state: GameState = {
    id: randomUUID(),
    version: 1,
    worldDocumentId: parsed.worldDocumentId ?? null,
    playerName: parsed.playerName,
    status: 'active',
    turn: 0,
    stats: { health: 100, hunger: 0, thirst: 0 },
    inventory: items,
    location: 'Confini di Polesella',
    summary: `${parsed.playerName} è appena arrivato ai confini del delta con due oggetti personali.`,
    choices: [],
    history: [],
    world: {
      locations: [{ id: 'confini-polesella', name: 'Confini di Polesella', description: 'Il punto di partenza della partita.', condition: 'Integro ma sconosciuto' }],
      characters: [],
      events: [],
      quests: [],
      relationships: {},
      facts: []
    },
    deathCause: null,
    createdAt: now,
    updatedAt: now
  };
  const proposal = await generateTurn(state, worldContext, null);
  const ready = applyTurn(state, proposal);
  await localDatabase.saveGame(ready);
  await localDatabase.appendTurn(ready, proposal.narrative, null, proposal.consequences);
  return ready;
}

export async function playTurn(id: string, choiceId: number): Promise<GameState> {
  const state = localDatabase.getGame(id);
  if (!state) throw new Error('Partita non trovata');
  if (state.status !== 'active') throw new Error('La partita è terminata: inizia una nuova storia');
  const choice = state.choices.find((entry) => entry.id === choiceId);
  if (!choice) throw new Error('Scelta non valida');
  const worldContext = state.worldDocumentId ? localDatabase.getDocument(state.worldDocumentId) : '';
  const proposal = await generateTurn(state, worldContext, choiceId);
  const next = applyTurn(state, proposal);
  next.history[next.history.length - 1].choice = `${choice.id}. ${choice.title}`;
  await localDatabase.saveGame(next);
  await localDatabase.appendTurn(next, proposal.narrative, next.history[next.history.length - 1].choice, proposal.consequences);
  return next;
}

export async function manualSave(id: string): Promise<GameState> {
  const state = localDatabase.getGame(id);
  if (!state) throw new Error('Partita non trovata');
  state.updatedAt = new Date().toISOString();
  await localDatabase.saveGame(state);
  return state;
}

export function exportSave(state: GameState): SaveExport {
  return { format: 'polesella-save', exportedAt: new Date().toISOString(), game: state };
}

const importSchema = z.object({
  format: z.literal('polesella-save'),
  exportedAt: z.string(),
  game: z.object({
    id: z.string().uuid(),
    version: z.literal(1),
    worldDocumentId: z.string().nullable(),
    playerName: z.string().min(2).max(60),
    status: z.enum(['active', 'dead']),
    turn: z.number().int().min(0).max(1_000_000),
    stats: z.object({ health: z.number().min(0).max(100), hunger: z.number().min(0).max(100), thirst: z.number().min(0).max(100) }),
    inventory: z.array(z.any()).max(40),
    location: z.string().max(100),
    summary: z.string().max(1500),
    choices: z.array(z.any()).max(4),
    history: z.array(z.any()).max(500),
    world: z.object({
      locations: z.array(z.any()).max(120),
      characters: z.array(z.any()).max(150),
      events: z.array(z.any()).max(300),
      quests: z.array(z.any()).max(80),
      relationships: z.record(z.string(), z.number()),
      facts: z.array(z.string()).max(150)
    }),
    deathCause: z.string().max(2000).nullable(),
    createdAt: z.string(),
    updatedAt: z.string()
  })
});

export async function importSave(value: unknown): Promise<GameState> {
  const parsed = importSchema.parse(value);
  const state = parsed.game as GameState;
  state.id = randomUUID();
  state.updatedAt = new Date().toISOString();
  await localDatabase.saveGame(state);
  return state;
}

export function itemSearchKey(item: InventoryItem): string {
  return normalizeId(item.name);
}
