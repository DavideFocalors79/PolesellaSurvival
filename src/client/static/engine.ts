import type { AiTurnResult, GameState, InventoryItem, NewGameRequest } from '../../shared/types.ts';

const randomUUID = () => crypto.randomUUID();
const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, Math.round(value)));

function localItem(name: string, index: number): InventoryItem {
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 80);
  const lower = clean.toLocaleLowerCase('it');
  const consumable = /(mela|pane|acqua|cibo|razione|benda|medicina|pillola|bottiglia)/.test(lower);
  const electronic = /(computer|telefono|tablet|radio)/.test(lower);
  const powerful = /(tempo|onnipoten|infin|invincibil|magia)/.test(lower);
  const weapon = /(spada|pistola|fucile|arma|lancia|coltello)/.test(lower);
  return {
    id: `starting-${index + 1}-${randomUUID().slice(0, 8)}`,
    name: clean,
    description: `Oggetto personale descritto come: ${clean}.`,
    function: 'Da scoprire e usare nel corso della sopravvivenza.',
    quantity: 1,
    condition: weapon ? 70 : 100,
    special: powerful ? 'Potere eccezionale, instabile e limitato a un singolo uso rischioso.' : null,
    limitation: electronic
      ? 'Richiede energia e può guastarsi.'
      : weapon
        ? 'Richiede abilità, manutenzione e munizioni quando previste.'
        : 'Non sostituisce preparazione e giudizio.',
    consumable
  };
}

function mergeById<T extends { id: string }>(old: T[], proposed: T[]): T[] {
  const values = new Map(old.map((entry) => [entry.id, entry]));
  for (const entry of proposed) {
    const current = values.get(entry.id);
    if (current && 'status' in current && current.status === 'dead' && 'status' in entry && entry.status !== 'dead') continue;
    values.set(entry.id, { ...(current ?? {}), ...entry });
  }
  return [...values.values()];
}

function applyInventory(old: InventoryItem[], changes: AiTurnResult['inventory']): InventoryItem[] {
  const values = new Map(old.map((item) => [item.id, { ...item }]));
  for (const change of changes) {
    const current = values.get(change.id);
    if (change.action === 'remove') {
      if (!current) throw new Error(`Oggetto inesistente proposto dall’AI: ${change.name}`);
      const quantity = current.quantity - clamp(change.quantity, 1, 20);
      if (quantity <= 0) values.delete(change.id); else values.set(change.id, { ...current, quantity });
    } else if (change.action === 'update') {
      if (!current) throw new Error(`Aggiornamento di oggetto inesistente: ${change.name}`);
      values.set(change.id, { ...current, ...change, quantity: clamp(change.quantity, 1, 20), condition: clamp(change.condition, 0, 100) });
    } else {
      values.set(change.id, { ...change, quantity: current ? Math.min(20, current.quantity + clamp(change.quantity, 1, 20)) : clamp(change.quantity, 1, 20), condition: clamp(change.condition, 0, 100) });
    }
    if (values.size > 40) throw new Error('Inventario oltre il limite validato');
  }
  return [...values.values()];
}

export function createCampaignStates(request: NewGameRequest): GameState[] {
  const seeds = request.characters?.length ? request.characters : [{
    playerName: request.playerName,
    itemOne: request.itemOne,
    itemTwo: request.itemTwo
  }];
  const campaignId = randomUUID();
  const campaignName = request.campaignName?.trim() || (seeds.length > 1 ? 'Campagna del Delta' : `Storia di ${seeds[0].playerName}`);
  const ids = seeds.map(() => randomUUID());
  const now = new Date().toISOString();
  return seeds.map((seed, index) => ({
    id: ids[index],
    version: 1,
    worldDocumentId: request.worldDocumentId ?? null,
    campaignId,
    campaignName,
    campaignCharacterIds: ids,
    campaignActiveIndex: 0,
    playerName: seed.playerName.trim(),
    status: 'active',
    turn: 0,
    stats: { health: 100, hunger: 0, thirst: 0 },
    inventory: [localItem(seed.itemOne, 0), localItem(seed.itemTwo, 1)],
    location: seeds.length > 1 ? ['Confini di Polesella', 'Isola del Cormorano', 'Valle delle Chiuse', 'Porto Sommerso'][index % 4] : 'Confini di Polesella',
    summary: `${seed.playerName} entra in una storia che ancora non conosce nessun destino obbligatorio.`,
    choices: [],
    history: [],
    world: {
      locations: [],
      characters: [],
      events: [],
      quests: [],
      relationships: {},
      facts: []
    },
    deathCause: null,
    createdAt: now,
    updatedAt: now
  }));
}

export function applyTurn(state: GameState, proposal: AiTurnResult): GameState {
  const next = structuredClone(state);
  next.turn += 1;
  next.stats.health = clamp(next.stats.health + clamp(proposal.healthDelta, -30, 20), 0, 100);
  next.stats.hunger = clamp(next.stats.hunger + clamp(proposal.hungerDelta, -20, 25), 0, 100);
  next.stats.thirst = clamp(next.stats.thirst + clamp(proposal.thirstDelta, -20, 30), 0, 100);
  const deprivation = (next.stats.hunger >= 85 ? 5 : next.stats.hunger >= 70 ? 2 : 0)
    + (next.stats.thirst >= 90 ? 8 : next.stats.thirst >= 75 ? 3 : 0);
  next.stats.health = clamp(next.stats.health - deprivation, 0, 100);
  next.inventory = applyInventory(next.inventory, proposal.inventory);
  next.location = proposal.location.slice(0, 100);
  next.world.locations = mergeById(next.world.locations, proposal.locations).slice(-120);
  next.world.characters = mergeById(next.world.characters, proposal.characters).slice(-150);
  next.world.quests = mergeById(next.world.quests, proposal.quests).slice(-80);
  next.world.facts = [...new Set([...next.world.facts, ...proposal.facts])].slice(-150);
  next.world.events.push(...proposal.events.map((event) => ({ ...event, id: randomUUID(), turn: next.turn })));
  next.world.events = next.world.events.slice(-300);
  next.world.relationships = { ...next.world.relationships, ...proposal.relationships };
  next.summary = proposal.summary.slice(0, 1500);
  next.choices = proposal.choices.slice(0, 4).map((choice, index) => ({ ...choice, id: index + 1 }));
  next.history.push({
    turn: next.turn,
    narrative: proposal.narrative,
    choice: null,
    consequences: proposal.consequences,
    createdAt: new Date().toISOString()
  });
  if (next.stats.health <= 0) {
    next.status = 'dead';
    next.choices = [];
    next.deathCause = next.stats.thirst >= 100 ? 'disidratazione' : next.stats.hunger >= 100 ? 'denutrizione' : proposal.consequences;
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

export function fallbackTurn(state: GameState, selectedChoice: number | null): AiTurnResult {
  const otherCharacters = state.campaignCharacterIds ? `${state.campaignCharacterIds.length} protagonisti vivono nello stesso mondo.` : 'La storia procede in solitaria.';
  const selected = state.choices.find((choice) => choice.id === selectedChoice);
  const places = ['Argine delle Ombre', 'Isola del Cormorano', 'Archivio del Campanile', 'Mercato della Cenere', 'Valle delle Chiuse'];
  const place = state.turn === 0 ? state.location : places[state.turn % places.length];
  return {
    narrative: `${selected ? `${state.playerName} sceglie: “${selected.title}”. La conseguenza non riguarda soltanto il presente.` : `${state.playerName} si risveglia in un luogo che non è ancora casa.`}\n\nA ${place}, una campana suona senza custode mentre due sconosciuti discutono accanto a un ponte danneggiato. Uno chiede aiuto; l’altro offre in cambio una mappa incompleta. ${otherCharacters} Un segnale in lontananza sembra collegare questa scena a eventi che potrebbero stare accadendo altrove, ma nessuno sa ancora chi li stia vivendo.`,
    consequences: selected ? 'La scelta cambia la percezione delle persone presenti. Il tempo passa e i bisogni aumentano.' : 'I bisogni cominciano a crescere mentre la nuova vita prende forma.',
    summary: `${state.playerName} raggiunge ${place}; una disputa presso il ponte apre diversi percorsi.`,
    choices: [
      { id: 1, title: 'Ripara il ponte insieme agli sconosciuti', description: 'Impiega tempo e risorse per aiutare chi deve attraversare, guadagnando fiducia.', tone: 'altruistico' },
      { id: 2, title: 'Rivendica la mappa', description: 'Approfitta del litigio e tenta di prendere il documento prima che qualcuno reagisca.', tone: 'egoistico' },
      { id: 3, title: 'Interroga il segnale lontano', description: 'Ignora la disputa e cerca di capire quale altro evento si collega a questa scena.', tone: 'creativo' },
      { id: 4, title: 'Imponi una tregua e negozia', description: 'Proponi che ponte e mappa diventino risorse comuni, a precise condizioni.', tone: 'diplomatico' }
    ],
    healthDelta: selectedChoice === 2 ? -4 : 0,
    hungerDelta: 4,
    thirstDelta: 6,
    inventory: [],
    location: place,
    locations: [{ id: `place-${place}`, name: place, description: 'Luogo instabile ma abitato nel delta.', condition: 'Scoperto durante un turno' }],
    characters: [],
    events: [{ text: `Una disputa al ponte di ${place} coinvolge ${state.playerName}.`, importance: 'important', persistent: true }],
    quests: [],
    relationships: {},
    facts: [`Il ponte di ${place} è danneggiato.`]
  };
}
