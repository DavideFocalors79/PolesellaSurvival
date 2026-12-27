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
  narrative: z.string().min(80).max(5000), consequences: z.string().max(2000),
  summary: z.string().min(20).max(1500),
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
  const parsed = z.object({ items: z.array(item).length(2) }).parse(result);
  return parsed.items.map((value, index) => ({ ...value, id: value.id || `starting-${index + 1}` })) as [InventoryItem, InventoryItem];
}

export async function narrateTurn(state: GameState, worldDocument: string, companions: GameState[], selectedChoice: number | null): Promise<AiTurnResult> {
  if (!localConfig().apiKey) return fallbackTurn(state, selectedChoice);
  const result = await ask(
    `Sei il game master di una campagna a turni con più protagonisti su uno stesso mondo.
Il personaggio attuale deve avere una storia locale distinta e può incontrare conseguenze delle azioni degli altri protagonisti.
Non imporre missioni obbligatorie e non resuscitare personaggi morti. Rispetta il PDF.
Restituisci JSON: narrative,consequences,summary,choices[4],healthDelta,hungerDelta,thirstDelta,inventory(action add/remove/update),location,locations,characters,events,quests,relationships,facts. Tutti i delta, quantity, condition, attitude e id di scelta devono essere numeri JSON senza virgolette.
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
  const parsed = turnSchema.parse(result);
  return { ...parsed, choices: parsed.choices.map((choice, index) => ({ ...choice, id: index + 1 })) };
}
