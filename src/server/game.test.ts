import { describe, expect, it } from 'vitest';
import type { AiTurnResult, GameState } from '../shared/types.ts';
import { applyTurn } from './game.ts';

function state(): GameState {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    version: 1,
    worldDocumentId: null,
    playerName: 'Ada',
    status: 'active',
    turn: 1,
    stats: { health: 50, hunger: 90, thirst: 95 },
    inventory: [{
      id: 'canteen', name: 'Borraccia', description: 'Acqua', function: 'Bere', quantity: 1,
      condition: 80, special: null, limitation: 'Va riempita', consumable: true
    }],
    location: 'Polesella',
    summary: 'La storia è iniziata.',
    choices: [],
    history: [],
    world: { locations: [], characters: [], events: [], quests: [], relationships: {}, facts: [] },
    deathCause: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  };
}

function proposal(): AiTurnResult {
  return {
    narrative: 'Una scena sufficientemente lunga per rappresentare un turno narrativo reale e verificabile.',
    consequences: 'Il tempo passa.',
    summary: 'Un nuovo turno è stato generato.',
    choices: [1, 2, 3, 4].map((id) => ({ id, title: `Scelta ${id}`, description: 'Una decisione significativa.', tone: 'neutra' })),
    healthDelta: 0,
    hungerDelta: 0,
    thirstDelta: 0,
    inventory: [],
    location: 'Polesella',
    locations: [],
    characters: [],
    events: [],
    quests: [],
    relationships: {},
    facts: []
  };
}

describe('validated game engine', () => {
  it('caps AI stat changes and applies deprivation damage', () => {
    const change = proposal();
    change.healthDelta = 40;
    change.hungerDelta = 50;
    change.thirstDelta = 60;
    const next = applyTurn(state(), change);
    expect(next.stats).toEqual({ health: 57, hunger: 100, thirst: 100 });
  });

  it('ends the game when deprivation consumes the final health', () => {
    const current = state();
    current.stats.health = 7;
    const next = applyTurn(current, proposal());
    expect(next.status).toBe('dead');
    expect(next.stats.health).toBe(0);
    expect(next.choices).toEqual([]);
    expect(next.deathCause).toBeTruthy();
  });

  it('does not resurrect an existing dead character', () => {
    const current = state();
    current.world.characters.push({
      id: 'mara', name: 'Mara', description: 'Conosciuta', status: 'dead', attitude: 10, notes: 'Caduta'
    });
    const change = proposal();
    change.characters.push({
      id: 'mara', name: 'Mara', description: 'Ritorna', status: 'alive', attitude: 0, notes: 'Incontrata'
    });
    const next = applyTurn(current, change);
    expect(next.world.characters[0].status).toBe('dead');
  });

  it('preserves persistent facts and updates inventory through validated quantities', () => {
    const current = state();
    current.world.facts = ['Il ponte è crollato'];
    const change = proposal();
    change.facts = ['Il ponte è crollato', 'Il rifugio nord è abitato'];
    change.inventory = [{
      ...current.inventory[0], action: 'remove', quantity: 1
    }];
    const next = applyTurn(current, change);
    expect(next.inventory).toEqual([]);
    expect(next.world.facts).toEqual(['Il ponte è crollato', 'Il rifugio nord è abitato']);
  });
});
