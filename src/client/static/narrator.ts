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

async function ask(system: string, user: object): Promise<unknown> {
  const config = localConfig();
  if (!config.apiKey) throw new Error('AI_NOT_CONFIGURED');
  if (config.provider === 'gemini') {
    const model = config.model.replace(/^models\//, '');
    const response = await providerFetch(config, `${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(user) }] }],
        generationConfig: {
          temperature: 0.85,
          responseMimeType: 'application/json'
        }
      }),
      signal: AbortSignal.timeout(90_000)
    });
    const body = await response.json() as {
      error?: { message?: string };
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    if (!response.ok) throw new Error(body.error?.message || `Gemini: errore ${response.status}`);
    const content = body.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('');
    if (!content) throw new Error('Gemini ha restituito una risposta vuota');
    const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    return JSON.parse(fenced?.[1] || content);
  }
  const response = await providerFetch(config, `${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.85,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(user) }]
    }),
    signal: AbortSignal.timeout(90_000)
  });
  const body = await response.json() as { error?: { message?: string }; choices?: Array<{ message?: { content?: string } }> };
  if (!response.ok) throw new Error(body.error?.message || `AI: errore ${response.status}`);
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error('Risposta AI vuota');
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return JSON.parse(fenced?.[1] || content);
}

async function providerFetch(config: LocalConfig, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`Il provider ${config.provider} non ha risposto entro il tempo previsto.`);
    }
    throw new Error(`Impossibile contattare il provider ${config.provider}. Verifica chiave, modello, URL base e le autorizzazioni CORS oppure attiva la modalità locale.`);
  }
}

export async function testAiConnection(): Promise<void> {
  const config = localConfig();
  if (!config.apiKey) throw new Error('Inserisci prima una chiave API');
  const result = await ask(
    'Esegui una verifica tecnica. Rispondi esclusivamente con JSON valido: {"ok":true}',
    { check: true }
  );
  if (typeof result !== 'object' || result === null || !('ok' in result) || result.ok !== true) {
    throw new Error('Il provider ha risposto, ma non supporta il formato JSON richiesto.');
  }
}

export async function startingItems(names: [string, string], world: string): Promise<[InventoryItem, InventoryItem]> {
  const config = localConfig();
  if (!config.apiKey) return names.map((name, index) => ({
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
  const result = await ask(
    'Bilancia due oggetti richiesti liberamente per un RPG. Nega onnipotenza e risorse infinite. JSON: {"items":[]} con id,name,description,function,quantity,condition,special,limitation,consumable. IMPORTANTE: quantity e condition devono essere numeri JSON senza virgolette, non stringhe.',
    { names, worldContext: world.slice(0, 40_000) }
  );
  const proposed = list(record(result).items);
  const normalized = Array.from({ length: 2 }, (_, index) => {
    const candidate = normalizeItem(proposed[index]);
    return candidate ?? normalizeItem({
      name: names[index],
      description: `Oggetto iniziale: ${names[index]}.`,
      function: 'Da usare in modo creativo durante la sopravvivenza.',
      quantity: 1,
      condition: 100,
      special: null,
      limitation: 'Soggetto a contesto, usura e buon senso.',
      consumable: false
    });
  });
  const parsed = z.object({ items: z.array(item).length(2) }).safeParse({ items: normalized });
  if (!parsed.success) throw new Error('L’AI non ha restituito due oggetti iniziali validi. Riprova o usa la modalità locale.');
  return parsed.data.items.map((value, index) => ({ ...value, id: value.id || `starting-${index + 1}` })) as [InventoryItem, InventoryItem];
}

export async function narrateTurn(state: GameState, worldDocument: string, companions: GameState[], selectedChoice: number | null): Promise<AiTurnResult> {
  if (!localConfig().apiKey) return fallbackTurn(state, selectedChoice);
  const result = await ask(
    `Sei il game master di una campagna a turni con più protagonisti su uno stesso mondo.
Il personaggio attuale deve avere una storia locale distinta e può incontrare conseguenze delle azioni degli altri protagonisti.
Non imporre missioni obbligatorie e non resuscitare personaggi morti. Rispetta il PDF.
Restituisci esclusivamente un oggetto JSON con questa struttura:
{
 "narrative":"testo lungo", "consequences":"testo", "summary":"testo",
 "choices":[{"id":1,"title":"testo","description":"testo","tone":"testo"}, {"id":2,"title":"testo","description":"testo","tone":"testo"}, {"id":3,"title":"testo","description":"testo","tone":"testo"}, {"id":4,"title":"testo","description":"testo","tone":"testo"}],
 "healthDelta":0, "hungerDelta":0, "thirstDelta":0,
 "inventory":[], "location":"luogo",
 "locations":[{"id":"id","name":"nome","description":"testo","condition":"testo"}],
 "characters":[{"id":"id","name":"nome","description":"testo","status":"alive","attitude":0,"notes":"testo"}],
 "events":[{"text":"testo","importance":"minor","persistent":false}],
 "quests":[], "relationships":{}, "facts":[]
}
Ogni choice deve avere sempre title, description e tone come stringhe. Ogni location deve avere description e condition. Ogni event deve avere text, importance tra minor/important/critical e persistent booleano.
Tutti i delta, quantity, condition, attitude e id di scelta devono essere numeri JSON senza virgolette. Se un elenco è vuoto usa [].
Le modifiche saranno validate dal motore; non scrivere direttamente nel database.`,
    {
      worldDocument: worldDocument.slice(0, 80_000),
      currentCharacter: state.playerName,
      selectedChoice,
      selectedChoiceDetails: state.choices.find((choice) => choice.id === selectedChoice),
      stats: state.stats,
      inventory: state.inventory,
      location: state.location,
      turn: state.turn + 1,
      summary: state.summary,
      history: state.history.slice(-8),
      persistentWorld: state.world,
      otherProtagonists: companions.filter((character) => character.id !== state.id).map((character) => ({
        name: character.playerName, status: character.status, location: character.location,
        summary: character.summary, recentEvents: character.world.events.slice(-5)
      }))
    }
  );
  const parsed = turnSchema.safeParse(normalizeTurnResult(result, state.inventory, state.world, state.location));
  if (!parsed.success) {
    throw new Error(`La risposta AI contiene ancora dati non validi (${parsed.error.issues[0]?.path.join('.') || 'formato'}). Passa temporaneamente alla modalità locale o riprova.`);
  }
  return { ...parsed.data, choices: parsed.data.choices.map((choice, index) => ({ ...choice, id: index + 1 })) };
}
