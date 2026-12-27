import { z } from 'zod';
import type { AiConfigPublic, AiTurnResult, GameState, InventoryItem } from '../../shared/types.ts';
import { fallbackTurn } from './engine.ts';

const configKey = 'polesella.ai-config';
type LocalConfig = {
  provider: 'openai' | 'compatible' | 'gemini';
  baseUrl: string;
  model: string;
  apiKey: string;
};

const item = z.object({
  id: z.string(), name: z.string().min(1).max(80), description: z.string().max(500),
  function: z.string().max(300), quantity: z.coerce.number().int().min(1).max(20),
  condition: z.coerce.number().min(0).max(100), special: z.string().max(300).nullable(),
  limitation: z.string().max(300).nullable(), consumable: z.boolean()
});
const turnSchema = z.object({
  narrative: z.string().min(20).max(5000), consequences: z.string().max(2000),
  summary: z.string().min(10).max(1500),
  choices: z.array(z.object({ id: z.coerce.number().int(), title: z.string().max(80), description: z.string().max(280), tone: z.string().max(40) })).length(4),
  healthDelta: z.coerce.number().min(-50).max(40), hungerDelta: z.coerce.number().min(-30).max(50), thirstDelta: z.coerce.number().min(-40).max(60),
  inventory: z.array(item.extend({ action: z.enum(['add', 'remove', 'update']) })).max(12),
  location: z.string().max(100),
  locations: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), condition: z.string() })).max(8),
  characters: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), status: z.enum(['alive', 'dead', 'missing', 'unknown']), attitude: z.coerce.number(), notes: z.string() })).max(10),
  events: z.array(z.object({ text: z.string(), importance: z.enum(['minor', 'important', 'critical']), persistent: z.boolean() })).max(8),
  quests: z.array(z.object({ id: z.string(), title: z.string(), objective: z.string(), status: z.enum(['active', 'completed', 'failed', 'abandoned']) })).max(8),
  relationships: z.record(z.string(), z.coerce.number().min(-100).max(100)),
  facts: z.array(z.string()).max(10)
});

type UnknownRecord = Record<string, unknown>;
class ProviderResponseError extends Error {}
class ProviderRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function record(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : {};
}

function text(value: unknown, fallback = '', limit = 500): string {
  if (typeof value === 'string') return value.trim().slice(0, limit) || fallback;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).slice(0, limit);
  const source = record(value);
  const nested = source.text ?? source.description ?? source.content ?? source.message ?? source.value ?? source.title ?? source.name;
  return typeof nested === 'string' ? nested.trim().slice(0, limit) : fallback;
}

function number(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boundedNumber(value: unknown, minimum: number, maximum: number, fallback = 0, integer = false): number {
  const normalized = Math.min(maximum, Math.max(minimum, finiteNumber(value) ?? fallback));
  return integer ? Math.round(normalized) : normalized;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function minimumText(value: unknown, minimum: number, fallback: string, limit: number): string {
  const normalized = text(value, fallback, limit);
  return normalized.length >= minimum ? normalized : fallback;
}

function identifier(value: unknown, prefix: string): string {
  return text(value) || `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function mergeDefined(existing: UnknownRecord, incoming: UnknownRecord): UnknownRecord {
  return {
    ...existing,
    ...Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== null && value !== undefined))
  };
}

function enumText(value: unknown, allowed: readonly string[], fallback: string): string {
  const normalized = typeof value === 'string' ? value : '';
  return allowed.includes(normalized) ? normalized : fallback;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function compactEdges(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const half = Math.floor((limit - 3) / 2);
  return `${value.slice(0, half).trim()}…${value.slice(-half).trim()}`;
}

export function compactTurnContext(state: GameState, worldDocument: string, companions: GameState[], selectedChoice: number | null) {
  const selected = state.choices.find((choice) => choice.id === selectedChoice);
  const persistentEvents = state.world.events.filter((event) => event.persistent);
  const criticalEvents = state.world.events.filter((event) => event.importance === 'critical');
  const worldAnchors = [...new Map([
    ...persistentEvents,
    ...criticalEvents
  ].map((event) => [event.id, event])).values()].map((event) => ({
    id: event.id,
    text: compactEdges(event.text, event.importance === 'critical' ? 110 : 72),
    critical: event.importance === 'critical',
    persistent: event.persistent
  }));
  const recentEvents = [...new Map([
    ...criticalEvents.slice(-3),
    ...state.world.events.slice(-4)
  ].map((event) => [event.id, event])).values()].slice(-6).map((event) => ({
    text: event.text.slice(0, 140),
    importance: event.importance
  }));
  const recentHistory = state.history.slice(-2).map((entry) => ({
    choice: entry.choice?.slice(0, 100) || null,
    outcome: entry.consequences?.slice(0, 220) || ''
  }));
  const inventory = state.inventory.map((item) => ({
    id: item.id,
    name: item.name.slice(0, 80),
    quantity: item.quantity,
    condition: item.condition,
    use: item.function,
    limit: item.limitation,
    special: item.special,
    consumable: item.consumable
  }));
  const otherCharacters = companions
    .filter((character) => character.id !== state.id)
    .map((character) => ({
      id: character.id,
      name: character.playerName.slice(0, 60),
      location: character.location.slice(0, 100),
      status: character.status
    }));
  const knownPeople = [
    ...state.world.characters.filter((character) => character.status === 'dead' || character.status === 'missing'),
    ...state.world.characters.slice(-5)
  ];
  const documentExcerpt = compactDocument(worldDocument, [state.location, state.summary, selected?.description || selected?.title || '']);
  return {
    character: state.playerName,
    location: state.location,
    turn: state.turn + 1,
    stats: state.stats,
    inventory,
    summary: state.summary.slice(0, 450),
    selectedChoice: selected ? {
      id: selected.id,
      title: selected.title.slice(0, 80),
      description: selected.description,
      tone: selected.tone.slice(0, 40)
    } : null,
    recentHistory,
    facts: [...new Set(state.world.facts)].slice(-6).map((fact) => fact.slice(0, 140)),
    recentEvents,
    activeQuests: state.world.quests.filter((quest) => quest.status === 'active').map((quest) => ({
      id: quest.id,
      title: quest.title,
      objective: quest.objective
    })),
    knownPeople: [...new Map(knownPeople.map((character) => [character.id, character])).values()].map((character) => ({
      id: character.id, name: character.name.slice(0, 80), status: character.status
    })),
    locations: state.world.locations.slice(-5).map((location) => ({
      id: location.id, name: location.name.slice(0, 80), condition: location.condition.slice(0, 80)
    })),
    otherCharacters,
    relationships: state.world.relationships,
    worldAnchors,
    documentExcerpt
  };
}

function compactDocument(document: string, hints: string[]): string {
  const limit = 6_000;
  if (!document || document.length <= limit) return document;
  const normalizedHints = hints.flatMap((hint) => hint.toLowerCase().split(/\W+/u)).filter((word) => word.length >= 4);
  const passages = document.split(/(?:\n{2,}|(?<=[.!?])\s+)/u).filter(Boolean);
  const ranked = passages
    .map((passage, index) => ({
      passage,
      index,
      score: normalizedHints.reduce((total, hint) => total + (passage.toLowerCase().includes(hint) ? 1 : 0), 0)
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const selected = ranked.slice(0, 8).sort((left, right) => left.index - right.index).map((entry) => entry.passage);
  const excerpt = selected.join('\n\n');
  return excerpt.slice(0, limit) || document.slice(0, limit);
}

function normalizeItem(value: unknown): UnknownRecord | null {
  const source = record(value);
  const name = text(source.name, '', 80);
  if (!name) return null;
  return {
    id: identifier(source.id, 'item'),
    name,
    description: text(source.description, name, 500),
    function: text(source.function, 'Uso da definire durante la storia.', 300),
    quantity: boundedNumber(source.quantity, 1, 20, 1, true),
    condition: boundedNumber(source.condition, 0, 100, 100),
    special: text(source.special, '', 300) || null,
    limitation: text(source.limitation, '', 300) || null,
    consumable: typeof source.consumable === 'boolean' ? source.consumable : false
  };
}

export function normalizeTurnResult(value: unknown, currentInventory: InventoryItem[] = [], currentWorld?: GameState['world'], currentLocation = 'Confini di Polesella'): unknown {
  const source = record(value);
  const choices = list(source.choices);
  const locations = list(source.locations).flatMap((entry) => {
    const item = typeof entry === 'string' ? { name: entry } : record(entry);
    const incomingId = text(item.id);
    const existing = currentWorld?.locations.find((candidate) => candidate.id === incomingId);
    if (!existing && !text(item.name)) return [];
    const values = existing ? mergeDefined(existing, { ...item, id: incomingId }) : item;
    return [{
      id: identifier(values.id, 'location'),
      name: text(values.name, existing?.name || 'Luogo scoperto'),
      description: text(values.description, existing?.description || 'Luogo presente nel mondo.'),
      condition: text(values.condition ?? values.state ?? values.status, existing?.condition || 'Stato non specificato')
    }];
  });
  const characters = list(source.characters).flatMap((entry) => {
    const item = typeof entry === 'string' ? { name: entry } : record(entry);
    const incomingId = text(item.id);
    const existing = currentWorld?.characters.find((candidate) => candidate.id === incomingId);
    if (!existing && !text(item.name)) return [];
    const values = existing ? mergeDefined(existing, { ...item, id: incomingId }) : item;
    const status = enumText(values.status, ['alive', 'dead', 'missing', 'unknown'], existing?.status || 'unknown');
    return [{
      id: identifier(values.id, 'character'),
      name: text(values.name, existing?.name || 'Sconosciuto'),
      description: text(values.description, existing?.description || 'Presenza incontrata durante la storia.'),
      status,
      attitude: boundedNumber(values.attitude, -100, 100, existing?.attitude ?? 0),
      notes: text(values.notes, existing?.notes || '')
    }];
  });
  const events = list(source.events).flatMap((entry) => {
    const item = typeof entry === 'string' ? { text: entry } : record(entry);
    if (!text(item.text ?? item.description ?? item.event)) return [];
    const importance = enumText(item.importance, ['minor', 'important', 'critical'], 'minor');
    return [{
      text: text(item.text ?? item.description ?? item.event, 'Si è verificato un evento nel mondo.'),
      importance,
      persistent: typeof item.persistent === 'boolean' ? item.persistent : false
    }];
  });
  const quests = list(source.quests).flatMap((entry) => {
    const item = typeof entry === 'string' ? { title: entry } : record(entry);
    const incomingId = text(item.id);
    const existing = currentWorld?.quests.find((candidate) => candidate.id === incomingId);
    if (!existing && !text(item.title)) return [];
    const values = existing ? mergeDefined(existing, { ...item, id: incomingId }) : item;
    const status = enumText(values.status, ['active', 'completed', 'failed', 'abandoned'], existing?.status || 'active');
    return [{
      id: identifier(values.id, 'quest'),
      title: text(values.title, existing?.title || 'Situazione aperta'),
      objective: text(values.objective ?? values.description, existing?.objective || 'Osserva gli sviluppi della situazione.'),
      status
    }];
  });
  const inventory = list(source.inventory).flatMap((entry) => {
    const item = record(entry);
    const incomingId = text(item.id);
    const existing = currentInventory.find((candidate) => candidate.id === incomingId);
    const merged = existing ? mergeDefined(existing, { ...item, id: incomingId }) : item;
    const action = enumText(item.action, ['add', 'remove', 'update'], '');
    if (existing && finiteNumber(item.quantity) === undefined) merged.quantity = existing.quantity;
    if (existing && finiteNumber(item.condition) === undefined) merged.condition = existing.condition;
    if (existing) {
      for (const field of ['name', 'description', 'function', 'special', 'limitation'] as const) {
        if (!text(item[field])) merged[field] = existing[field];
      }
    }
    if (action === 'add' || action === 'remove') {
      merged.quantity = finiteNumber(item.quantity) ?? 1;
    }
    if (existing && typeof item.consumable !== 'boolean') merged.consumable = existing.consumable;
    const normalized = normalizeItem(merged);
    const hasReference = action === 'add' || Boolean(existing);
    return normalized && Boolean(action) && hasReference
      ? [{ ...normalized, action }]
      : [];
  });
  const facts = list(source.facts).map((entry) => text(entry)).filter(Boolean);
  return {
    narrative: minimumText(source.narrative, 20, 'La scena prosegue nel delta. I dettagli disponibili sono incompleti, ma il mondo continua a cambiare e il protagonista deve scegliere come reagire.', 5000),
    consequences: text(source.consequences, 'Il mondo registra la scelta e continua a cambiare.', 2000),
    summary: minimumText(source.summary, 10, 'Il protagonista affronta una nuova situazione nel delta.', 1500),
    choices: Array.from({ length: 4 }, (_, index) => {
      const choice = record(choices[index]);
      return {
        id: index + 1,
        title: text(choice.title, `Scelta ${index + 1}`, 80),
        description: text(choice.description ?? choice.details, 'Agisci in base alle informazioni disponibili.', 280),
        tone: text(choice.tone ?? choice.style, 'neutro', 40)
      };
    }),
    healthDelta: boundedNumber(source.healthDelta, -50, 40),
    hungerDelta: boundedNumber(source.hungerDelta, -30, 50),
    thirstDelta: boundedNumber(source.thirstDelta, -40, 60),
    inventory: inventory.slice(0, 12),
    location: text(source.location, currentLocation, 100),
    locations: locations.slice(0, 8),
    characters: characters.slice(0, 10),
    events: events.slice(0, 8),
    quests: quests.slice(0, 8),
    relationships: Object.fromEntries(Object.entries(record(source.relationships)).slice(0, 100).flatMap(([key, value]) => {
      const normalizedKey = key.trim();
      if (!normalizedKey) return [];
      const parsed = finiteNumber(value);
      const existing = currentWorld?.relationships[normalizedKey];
      if (parsed === undefined) return existing === undefined ? [] : [[normalizedKey, existing]];
      return [[normalizedKey, boundedNumber(parsed, -100, 100)]];
    })),
    facts: facts.slice(0, 10)
  };
}

function localConfig(): LocalConfig {
  try {
    return {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      apiKey: '',
      ...JSON.parse(localStorage.getItem(configKey) || '{}')
    };
  } catch {
    return { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: '' };
  }
}

export function aiPublicConfig(): AiConfigPublic {
  const config = localConfig();
  const key = config.apiKey;
  return { configured: Boolean(key), provider: config.provider, baseUrl: config.baseUrl, model: config.model, keyHint: key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '' };
}

export function saveAiConfig(input: Partial<LocalConfig> & { apiKey?: string }): AiConfigPublic {
  const current = localConfig();
  const next = {
    provider: input.provider || current.provider,
    baseUrl: (input.baseUrl || current.baseUrl).replace(/\/+$/, ''),
    model: (input.model || current.model).trim(),
    apiKey: input.apiKey === '__KEEP__' || input.apiKey === undefined ? current.apiKey : input.apiKey.trim()
  } satisfies LocalConfig;
  localStorage.setItem(configKey, JSON.stringify(next));
  return aiPublicConfig();
}

async function ask(system: string, user: object, maxOutputTokens = 4_000): Promise<unknown> {
  const config = localConfig();
  if (!config.apiKey) throw new Error('AI_NOT_CONFIGURED');
  if (config.provider === 'gemini') {
    const model = config.model.replace(/^models\//, '');
    const body = await providerJson<{
      error?: { message?: string };
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    }>(config, `${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildGoogleRequest(model, system, user, maxOutputTokens)),
    });
    if (!body.ok) throw new Error(body.data.error?.message || `Gemini: errore ${body.status}`);
    const content = body.data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('');
    if (!content) throw new Error('Gemini ha restituito una risposta vuota');
    return parseModelJson(content);
  }
  const body = await providerJson<{ error?: { message?: string }; choices?: Array<{ message?: { content?: string } }> }>(config, `${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.65,
      max_tokens: maxOutputTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(user) }]
    }),
  });
  if (!body.ok) throw new Error(body.data.error?.message || `AI: errore ${body.status}`);
  const content = body.data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Risposta AI vuota');
  return parseModelJson(content);
}

export function parseModelJson(content: string): unknown {
  const parsed = parseModelJsonCandidates(content);
  return parsed.at(-1);
}

function parseModelJsonCandidates(content: string): unknown[] {
  const fenced = [...content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((match) => match[1]);
  const candidates = [content, ...fenced, ...extractJsonObjects(content)]
    .filter((candidate): candidate is string => Boolean(candidate));
  const parsed: unknown[] = [];
  for (const candidate of candidates) {
    try {
      parsed.push(JSON.parse(candidate.trim()));
    } catch {
      continue;
    }
  }
  if (!parsed.length) throw new Error('Il modello ha restituito testo non JSON. Riprova con Gemini Flash oppure passa alla modalità locale. Gemma può aggiungere testo Markdown intorno alla risposta.');
  return parsed;
}

function extractJsonObjects(content: string): string[] {
  const results: string[] = [];
  for (let start = content.indexOf('{'); start >= 0; start = content.indexOf('{', start + 1)) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    let end = -1;
    for (let index = start; index < content.length; index += 1) {
      const character = content[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') quoted = false;
      } else if (character === '"') {
        quoted = true;
      } else if (character === '{') {
        depth += 1;
      } else if (character === '}') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end >= 0) {
      results.push(content.slice(start, end + 1));
      start = end;
    }
  }
  return results;
}

export function buildGoogleRequest(model: string, system: string, user: object, maxOutputTokens = 4_000) {
  const isGemma = model.toLowerCase().startsWith('gemma-');
  const payload = JSON.stringify(user);
  return {
    ...(isGemma ? {} : { systemInstruction: { parts: [{ text: system }] } }),
    contents: [{
      role: 'user',
      parts: [{ text: isGemma ? `${system}\n\nCONTESTO E STATO JSON:\n${payload}` : payload }]
    }],
    generationConfig: {
      temperature: 0.65,
      ...(isGemma ? {} : { responseMimeType: 'application/json' }),
      maxOutputTokens
    }
  };
}

async function providerJson<T>(config: LocalConfig, url: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  let lastError: unknown;
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = controller ? globalThis.setTimeout(() => controller.abort(), 120_000) : undefined;
    try {
      const response = await fetch(url, { ...init, signal: controller?.signal });
      const transientStatus = response.status === 408 || response.status === 429 || response.status >= 500;
      const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'));
      let data: T;
      try {
        data = await response.json() as T;
      } catch (error) {
        if (controller?.signal.aborted) throw error;
        if (!response.ok) {
          if (transientStatus) {
            lastError = new Error(`errore temporaneo HTTP ${response.status}`);
            if (response.status === 429 && attempt >= 2) {
              const provider = config.provider === 'gemini' ? 'Gemini' : config.provider === 'openai' ? 'OpenAI' : 'Il provider configurato';
              throw new ProviderRateLimitError(`${provider} ha raggiunto il limite di richieste.`, retryAfterSeconds ?? 30);
            }
            if (attempt < attempts) {
              await waitBeforeRetry(response.status, retryAfterSeconds);
              continue;
            }
          }
          return { ok: false, status: response.status, data: {} as T };
        }
        throw new ProviderResponseError('Il provider ha restituito una risposta 200 non JSON. Verifica il modello configurato.');
      }
      if (!transientStatus) return { ok: response.ok, status: response.status, data };
      if (response.status === 429) {
        const message = (data as { error?: { message?: string } }).error?.message || '';
        const suggestedWait = retryAfterSeconds ?? parseRetryAfterMessage(message) ?? 30;
        throw new ProviderRateLimitError(message || 'Limite temporaneo Gemini raggiunto.', suggestedWait);
      }
      lastError = new Error(`errore temporaneo HTTP ${response.status}`);
      if (attempt < attempts) await waitBeforeRetry(response.status, retryAfterSeconds);
    } catch (error) {
      if (error instanceof ProviderRateLimitError) {
        const provider = config.provider === 'gemini' ? 'Gemini' : config.provider === 'openai' ? 'OpenAI' : 'Il provider configurato';
        if (attempt >= 2 || error.retryAfterSeconds > 60) {
          throw new Error(`${provider} ha raggiunto il limite di richieste. Riprova tra ${Math.max(1, Math.ceil(error.retryAfterSeconds))} secondi, verifica la quota del progetto oppure usa la modalità locale.`);
        }
        await waitBeforeRetry(429, error.retryAfterSeconds);
        continue;
      }
      if (error instanceof ProviderResponseError) throw error;
      lastError = error;
      if (controller?.signal.aborted) {
        if (attempt === attempts) throw new Error(`Il provider ${config.provider} non ha risposto entro 120 secondi. Riprova o passa alla modalità locale.`);
      }
      if (attempt < attempts) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, attempt * 750));
      }
    } finally {
      if (timeout !== undefined) globalThis.clearTimeout(timeout);
    }
  }
  const detail = lastError instanceof Error && lastError.message ? ` (${lastError.message})` : '';
  if (detail.includes('HTTP 503') && config.provider === 'gemini') {
    throw new Error('Gemini/Gemma è temporaneamente sovraccarico (503). Attendi qualche minuto, prova l’altro modello Gemma oppure usa la modalità locale; chiave, URL e CORS non risultano il problema.');
  }
  throw new Error(`Impossibile contattare il provider ${config.provider} dopo ${attempts} tentativi${detail}. Verifica chiave, modello, URL base e CORS oppure attiva la modalità locale.`);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return undefined;
  return Math.max(0, (timestamp - Date.now()) / 1000);
}

function parseRetryAfterMessage(message: string): number | undefined {
  const match = message.match(/(?:retry|try again) in\s+((?:[0-9.]+\s*[hms]\s*)+)/i)
    || message.match(/attendere\s+([0-9.]+)\s*s/i);
  if (!match) return undefined;
  const duration = match[1];
  const units = [...duration.matchAll(/([0-9.]+)\s*([hms])?/gi)];
  if (units.length === 0) return undefined;
  const seconds = units.reduce((total, unit) => {
    const value = Number(unit[1]);
    const multiplier = unit[2]?.toLowerCase() === 'h' ? 3600 : unit[2]?.toLowerCase() === 'm' ? 60 : 1;
    return total + value * multiplier;
  }, 0);
  return Number.isFinite(seconds) ? Math.max(1, seconds) : undefined;
}

async function waitBeforeRetry(status: number, suggestedWait?: number): Promise<void> {
  const delay = status === 429
    ? Math.max(1, suggestedWait ?? 30) * 1000
    : status === 503
      ? 3_000
      : 1_000;
  await new Promise((resolve) => globalThis.setTimeout(resolve, delay));
}

export async function testAiConnection(): Promise<string> {
  const config = localConfig();
  if (!config.apiKey) throw new Error('Inserisci prima una chiave API');
  if (config.provider === 'gemini') {
    const model = config.model.replace(/^models\//, '');
    const direct = await providerJson<{ name?: string; displayName?: string; error?: { message?: string } }>(
      config,
      `${config.baseUrl}/models/${encodeURIComponent(model)}?key=${encodeURIComponent(config.apiKey)}`,
      { method: 'GET' }
    );
    let canonical = direct.ok ? direct.data.name?.replace(/^models\//, '') : undefined;
    if (!canonical) {
      let pageToken = '';
      let match: { name?: string } | undefined;
      const visitedTokens = new Set<string>();
      while (!match && !visitedTokens.has(pageToken)) {
        visitedTokens.add(pageToken);
        const query = `${config.baseUrl}/models?key=${encodeURIComponent(config.apiKey)}&pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const listing = await providerJson<{
        models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
        nextPageToken?: string;
        error?: { message?: string };
      }>(
        config,
        query,
        { method: 'GET' }
      );
        if (!listing.ok) throw new Error(listing.data.error?.message || `Catalogo modelli non disponibile (errore ${listing.status}).`);
        const requested = normalizeModelName(config.model);
        match = listing.data.models?.find((candidate) => {
          if (!candidate.supportedGenerationMethods?.includes('generateContent')) return false;
          return normalizeModelName(candidate.displayName || '') === requested
            || normalizeModelName(candidate.name?.replace(/^models\//, '') || '') === requested;
        });
        pageToken = listing.data.nextPageToken || '';
        if (!pageToken) break;
      }
      canonical = match?.name?.replace(/^models\//, '');
    }
    if (!canonical) {
      throw new Error(`Modello “${config.model}” non trovato nel catalogo. Usa l’ID API restituito da AI Studio, ad esempio un ID gemma-…; puoi copiare il nome mostrato e l’app lo risolve automaticamente.`);
    }
    saveAiConfig({ model: canonical });
    if (canonical.toLowerCase().startsWith('gemma-')) {
      const result = await ask(
        'Verifica tecnica. Rispondi esclusivamente con JSON valido: {"ok":true}',
        { check: true },
        64
      );
      if (typeof result !== 'object' || result === null || !('ok' in result) || result.ok !== true) {
        throw new Error('Il modello Gemma ha risposto, ma non è in grado di restituire il JSON richiesto.');
      }
    }
    return canonical;
  }
  const result = await ask(
    'Esegui una verifica tecnica. Rispondi esclusivamente con JSON valido: {"ok":true}',
    { check: true }
  );
  if (typeof result !== 'object' || result === null || !('ok' in result) || result.ok !== true) {
    throw new Error('Il provider ha risposto, ma non supporta il formato JSON richiesto.');
  }
  return config.model;
}

function normalizeModelName(value: string): string {
  return value.toLowerCase().replace(/^models\//, '').replace(/[^a-z0-9]/g, '');
}

export async function startingItems(names: [string, string], _world: string): Promise<[InventoryItem, InventoryItem]> {
  return names.map((name, index) => ({
    id: `starting-${index + 1}-${crypto.randomUUID().slice(0, 8)}`,
    name: name.slice(0, 80),
    description: `Oggetto iniziale: ${name}.`,
    function: 'Da usare in modo creativo durante la sopravvivenza.',
    quantity: 1,
    condition: 100,
    special: /tempo|onnipoten|infin|invincibil/i.test(name) ? 'Potere eccezionale ma limitato a un singolo uso rischioso.' : null,
    limitation: 'Soggetto a contesto, usura e buon senso; non garantisce il successo.',
    consumable: /(cibo|mela|acqua|benda|medicina)/i.test(name)
  })) as [InventoryItem, InventoryItem];
}

export async function narrateTurn(state: GameState, worldDocument: string, companions: GameState[], selectedChoice: number | null): Promise<AiTurnResult> {
  if (!localConfig().apiKey) return fallbackTurn(state, selectedChoice);
  const context = compactTurnContext(state, worldDocument, companions, selectedChoice);
  const result = await ask(
    `Sei il game master di Polesella Survival. Continua la storia in italiano in modo conciso.
Non imporre missioni obbligatorie, non resuscitare i morti e rispetta i vincoli.
Restituisci solo questo JSON:
{
 "narrative":"2 brevi paragrafi", "consequences":"testo breve", "summary":"una riga",
 "choices":[{"id":1,"title":"breve","description":"breve","tone":"breve"},{"id":2,"title":"breve","description":"breve","tone":"breve"},{"id":3,"title":"breve","description":"breve","tone":"breve"},{"id":4,"title":"breve","description":"breve","tone":"breve"}],
 "healthDelta":0, "hungerDelta":0, "thirstDelta":0,
 "inventory":[{"action":"update","id":"id-esistente","name":"nome","description":"breve","function":"uso","quantity":1,"condition":100,"special":null,"limitation":null,"consumable":false}], "location":"luogo",
 "locations":[], "characters":[],
 "events":[{"text":"fatto breve","importance":"minor","persistent":false}],
 "quests":[], "relationships":{}, "facts":[]
}
Se un campo resta invariato usa [] o {}. Numeri senza virgolette. Usa id esistenti per location/characters/quests/inventory update o remove; usa add solo per un oggetto nuovo. Riporta soltanto entità cambiate o nuove.`,
    context
  );
  const parsed = turnSchema.safeParse(normalizeTurnResult(result, state.inventory, state.world, state.location));
  if (!parsed.success) {
    throw new Error(`La risposta AI contiene ancora dati non validi (${parsed.error.issues[0]?.path.join('.') || 'formato'}). Passa temporaneamente alla modalità locale o riprova.`);
  }
  return { ...parsed.data, choices: parsed.data.choices.map((choice, index) => ({ ...choice, id: index + 1 })) };
}
