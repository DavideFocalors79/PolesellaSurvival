import { z } from 'zod';
import type { GameState, InventoryItem, AiTurnResult } from '../shared/types.ts';
import { readConfig } from './config.ts';

const itemSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  function: z.string().max(300),
  quantity: z.coerce.number().int().min(1).max(20),
  condition: z.coerce.number().min(0).max(100),
  special: z.string().max(300).nullable(),
  limitation: z.string().max(300).nullable(),
  consumable: z.boolean(),
  action: z.enum(['add', 'remove', 'update'])
});
const locationSchema = z.object({
  id: z.string().max(100),
  name: z.string().max(100),
  description: z.string().max(500),
  condition: z.string().max(300)
});
const characterSchema = z.object({
  id: z.string().max(100),
  name: z.string().max(100),
  description: z.string().max(500),
  status: z.enum(['alive', 'dead', 'missing', 'unknown']),
  attitude: z.coerce.number().min(-100).max(100),
  notes: z.string().max(500)
});
const choiceSchema = z.object({
  id: z.coerce.number().int(),
  title: z.string().min(2).max(80),
  description: z.string().min(10).max(280),
  tone: z.string().max(40)
});
const turnSchema = z.object({
  narrative: z.string().min(80).max(5000),
  consequences: z.string().max(2000),
  summary: z.string().min(20).max(1500),
  choices: z.array(choiceSchema).length(4),
  healthDelta: z.coerce.number().min(-50).max(40),
  hungerDelta: z.coerce.number().min(-30).max(50),
  thirstDelta: z.coerce.number().min(-40).max(60),
  inventory: z.array(itemSchema).max(12),
  location: z.string().min(2).max(100),
  locations: z.array(locationSchema).max(8),
  characters: z.array(characterSchema).max(10),
  events: z.array(z.object({
    text: z.string().min(5).max(500),
    importance: z.enum(['minor', 'important', 'critical']),
    persistent: z.boolean()
  })).max(8),
  quests: z.array(z.object({
    id: z.string().max(100),
    title: z.string().max(100),
    objective: z.string().max(500),
    status: z.enum(['active', 'completed', 'failed', 'abandoned'])
  })).max(8),
  relationships: z.record(z.string(), z.coerce.number().min(-100).max(100)),
  facts: z.array(z.string().max(300)).max(10)
});

type ChatResponse = { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } };

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return JSON.parse(fenced?.[1] ?? raw);
}

async function requestAi(system: string, user: string): Promise<unknown> {
  const config = await readConfig();
  if (!config.apiKey) throw new Error('AI_NOT_CONFIGURED');
  if (config.provider === 'gemini') {
    const model = config.model.replace(/^models\//, '');
    const response = await fetch(`${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.85, responseMimeType: 'application/json' }
      }),
      signal: AbortSignal.timeout(90_000)
    });
    const body = await response.json() as {
      error?: { message?: string };
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    if (!response.ok) throw new Error(body.error?.message || `Gemini: richiesta fallita (${response.status})`);
    const content = body.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('');
    if (!content) throw new Error('Gemini ha restituito una risposta vuota');
    return extractJson(content);
  }
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.85,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    }),
    signal: AbortSignal.timeout(90_000)
  });
  const body = await response.json() as ChatResponse;
  if (!response.ok) throw new Error(body.error?.message || `Richiesta AI fallita (${response.status})`);
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error('L’AI ha restituito una risposta vuota');
  return extractJson(content);
}

export async function analyzeStartingItems(names: [string, string], worldContext: string): Promise<[InventoryItem, InventoryItem]> {
  try {
    const result = await requestAi(
      `Sei il referee di un RPG di sopravvivenza. Trasforma esattamente due oggetti liberamente richiesti in oggetti utili ma bilanciati.
Non autorizzare onnipotenza, invincibilità, risorse infinite o capacità che annullano il gioco. I limiti devono essere concreti.
Restituisci soltanto JSON: {"items":[...]} usando per ciascun elemento id,name,description,function,quantity,condition,special,limitation,consumable.
quantity 1-20, condition 0-100. Conserva l'identità più strettamente possibile.`,
      JSON.stringify({ worldContext: worldContext.slice(0, 50_000), requestedItems: names })
    );
    const parsed = z.object({ items: z.array(itemSchema.omit({ action: true })).length(2) }).parse(result);
    return parsed.items.map((item, index) => ({ ...item, id: item.id || `start-${index + 1}` })) as [InventoryItem, InventoryItem];
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'AI_NOT_CONFIGURED') throw error;
    return names.map((name, index) => balanceItemLocally(name, index)) as [InventoryItem, InventoryItem];
  }
}

export async function generateTurn(state: GameState, worldContext: string, selectedChoice: number | null): Promise<AiTurnResult> {
  try {
    const result = await requestAi(
      `Sei il game master di un RPG narrativo single-player emergente.
Regole: rispetta il documento mondo, ricorda le conseguenze permanenti, non inventare una missione obbligatoria, non ripetere le persone morte e mantieni i dati persistenti.
Genera una scena dettagliata e quattro scelte reali e radicalmente diverse: pacifica, aggressiva, egoistica/altruistica, diplomatica o imprevedibile/creativa.
Proponi cambiamenti moderati e plausibili; NON aggiornare il database: restituisci solo proposte JSON.
Lo schema esatto è narrative, consequences, summary, choices[4], healthDelta, hungerDelta, thirstDelta,
inventory (con azione add/remove/update), location, locations[], characters[], events[], quests[], relationships, facts.
Se è il primo turno (selectedChoice null), consequences è breve e i delta rappresentano l'avvio. Gli id degli oggetti esistenti devono essere conservati.`,
      JSON.stringify({
        worldDocument: worldContext.slice(0, 80_000),
        selectedChoice,
        selectedChoiceDetails: selectedChoice ? state.choices.find((choice) => choice.id === selectedChoice) : null,
        player: {
          name: state.playerName,
          stats: state.stats,
          inventory: state.inventory,
          location: state.location
        },
        turn: state.turn,
        summary: state.summary,
        recentHistory: state.history.slice(-8),
        world: state.world
      }, null, 2)
    );
    const parsed = turnSchema.parse(result);
    return { ...parsed, choices: parsed.choices.map((choice, index) => ({ ...choice, id: index + 1 })) };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'AI_NOT_CONFIGURED') throw error;
    return generateLocalTurn(state, selectedChoice);
  }
}

function balanceItemLocally(input: string, index: number): InventoryItem {
  const name = input.trim().replace(/\s+/g, ' ').slice(0, 80);
  const lower = name.toLocaleLowerCase('it');
  const consumable = /(mela|pane|acqua|cibo|razione|benda|medicina|pillola|bottiglia)/.test(lower);
  const electronic = /(computer|telefono|tablet|radio)/.test(lower);
  const weapon = /(spada|pistola|fucile|arma|lancia|coltello)/.test(lower);
  let limitation = 'Utilità limitata dal contesto; non sostituisce preparazione e giudizio.';
  if (electronic) limitation = 'Richiede energia e può guastarsi o perdere il segnale.';
  if (weapon) limitation = 'Richiede abilità, manutenzione e, se prevista, munizioni.';
  if (/(tempo|onnipoten|infin|invincibil)/.test(lower)) {
    limitation = 'Capacità ridotta e instabile: una singola attivazione rischiosa, dopo la quale è inutilizzabile.';
  }
  return {
    id: `starting-${index + 1}`,
    name,
    description: `Un oggetto iniziale descritto come: ${name}.`,
    function: 'Da scoprire e usare creativamente durante la sopravvivenza.',
    quantity: 1,
    condition: weapon ? 70 : 100,
    special: /tempo|magia|onnipoten|infin/.test(lower) ? 'Potere eccezionale ma inaffidabile e a uso limitato.' : null,
    limitation,
    consumable
  };
}

function generateLocalTurn(state: GameState, selectedChoice: number | null): AiTurnResult {
  const episode = state.turn + 1;
  const placeNames = ['Approdo di Polesella', 'Orto delle Brume', 'Viadotto Sommerso', 'Archivio del Campanile', 'Mercato della Cenere'];
  const place = placeNames[episode % placeNames.length];
  const selected = state.choices.find((choice) => choice.id === selectedChoice);
  const opener = selected
    ? `${state.playerName} sceglie: «${selected.title}». ${selected.description.replace(/\.$/, '')}. La decisione lascia un segno immediato e qualcuno, più avanti, ne prenderà atto.`
    : `Il mattino incontra ${state.playerName} fra l'acqua scura e le case di argilla. Il mondo è vivo, ma nessuno ha ancora scelto da che parte stare.`;
  return {
    narrative: `${opener}\n\nDa ${place} arriva un rumore irregolare: tre colpi, una pausa, poi due. Una giovane esploratrice sta liberando una trappola attorno a una botte di provviste, mentre sull'altra riva una figura incappucciata osserva in silenzio. Il vento spinge odori di canneto e ferro bruciato. Ogni strada promette qualcosa, ma anche una perdita diversa.`,
    consequences: selected ? 'La scelta altera la tua reputazione locale e obbliga le persone presenti a reagire. Il tempo passa: fame e sete avanzano.' : 'La situazione iniziale è stabilita. Fame e sete inizieranno ad aumentare con il passare dei turni.',
    summary: `Turno ${episode}: ${state.playerName} raggiunge ${place}. È presente un incontro con una giovane esploratrice e una figura ignota; una botte di provviste è contesa.`,
    choices: [
      { id: 1, title: 'Offri aiuto alla giovane', description: 'Presentati apertamente e aiutala a liberare la trappola, chiedendo solo una possibilità di dialogo.', tone: 'altruistico' },
      { id: 2, title: 'Prendi la botte', description: "Approfitta del caos, afferra le provviste e crea una via di fuga con un'azione rapida.", tone: 'aggressivo' },
      { id: 3, title: 'Segui la figura incappucciata', description: 'Ignora la disputa e cerca di scoprire chi osserva la scena e quale segreto custodisce.', tone: 'misterioso' },
      { id: 4, title: 'Negozia una divisione', description: 'Fai sentire la tua voce e proponi un patto: il bottino alla comunità, in cambio di accesso sicuro.', tone: 'diplomatico' }
    ],
    healthDelta: selectedChoice === 2 ? -4 : 0,
    hungerDelta: 4,
    thirstDelta: 6,
    inventory: [],
    location: place,
    locations: [{ id: `location-${episode}`, name: place, description: 'Zona di passaggio instabile lungo il delta del Po.', condition: 'Scoperta di recente' }],
    characters: [{
      id: 'explorer-nera',
      name: 'Nera',
      description: 'Esploratrice pratica, giovane e diffidente.',
      status: 'alive',
      attitude: selectedChoice === 1 || selectedChoice === 4 ? 15 : -5,
      notes: 'È stata vista presso una botte contesa.'
    }],
    events: [{ text: `Un incontro presso ${place} cambia gli equilibri locali.`, importance: 'important', persistent: true }],
    quests: [],
    relationships: { 'explorer-nera': selectedChoice === 1 || selectedChoice === 4 ? 15 : -5 },
    facts: [`${place} è accessibile tramite sentieri sconnessi.`]
  };
}
