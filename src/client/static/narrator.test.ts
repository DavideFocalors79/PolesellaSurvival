import { describe, expect, it, vi } from 'vitest';
import { buildGoogleRequest, compactTurnContext, normalizeTurnResult, parseModelJson, startingItems, testAiConnection } from './narrator.ts';
import type { GameState } from '../../shared/types.ts';

describe('AI turn response normalization', () => {
  it('creates starting items locally without an extra provider request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ apiKey: 'test-key', provider: 'gemini', model: 'gemini-2.5-flash' }),
      setItem: vi.fn()
    });
    try {
      const items = await startingItems(['Bussola', 'Vecchio computer'], '');
      expect(items.map((item) => item.name)).toEqual(['Bussola', 'Vecchio computer']);
      expect(items.every((item) => item.quantity === 1 && item.condition === 100)).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('verifies Gemini metadata without generating content', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(
        JSON.stringify({ name: 'models/gemini-2.5-flash' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ));
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('localStorage', {
        getItem: () => JSON.stringify({
          apiKey: 'test-key',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta'
        }),
        setItem: vi.fn()
      });
      try {
        await expect(testAiConnection()).resolves.toBe('gemini-2.5-flash');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain('/models/gemini-2.5-flash?key=test-key');
        expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');
      } finally {
        vi.unstubAllGlobals();
      }
  });

  it('resolves an AI Studio Gemma display name to its canonical API id', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Not found' } }), {
        status: 404, headers: { 'Content-Type': 'application/json' }
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        models: [{
          name: 'models/gemma-4-26b-preview',
          displayName: 'Gemma 4 26B',
          supportedGenerationMethods: ['generateContent']
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    let storedConfig = JSON.stringify({
      apiKey: 'test-key',
      provider: 'gemini',
      model: 'Gemma 4 26B',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta'
    });
    const setItem = vi.fn((_key: string, value: string) => { storedConfig = value; });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
      getItem: () => storedConfig,
      setItem
    });
    try {
      await expect(testAiConnection()).resolves.toBe('gemma-4-26b-preview');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(setItem).toHaveBeenCalledWith('polesella.ai-config', expect.stringContaining('gemma-4-26b-preview'));
      expect(fetchMock.mock.calls[2][0]).toContain('/models/gemma-4-26b-preview:generateContent');
      const generationBody = JSON.parse(fetchMock.mock.calls[2][1]?.body as string);
      expect(generationBody.generationConfig.maxOutputTokens).toBe(64);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends Gemma instructions as user content', () => {
    const body = buildGoogleRequest('gemma-3-4b-it', 'Esegui una verifica tecnica', { check: true });
    expect(body.systemInstruction).toBeUndefined();
    expect(body.generationConfig.responseMimeType).toBeUndefined();
    expect(body.contents[0].parts[0].text).toContain('Esegui una verifica tecnica');
    expect(body.contents[0].parts[0].text).toContain('{"check":true}');
  });

  it('extracts Gemma JSON surrounded by markdown and prose', () => {
    const content = '*Ecco la risposta richiesta:*\\n\\n```json\\n{\"ok\":true,\"nested\":{\"text\":\"{ valido }\"}}\\n```\\nNota finale.';
    expect(parseModelJson(content)).toEqual({ ok: true, nested: { text: '{ valido }' } });
  });

  it('extracts the first balanced JSON object from noisy output', () => {
    expect(parseModelJson('**Risposta:** {"ok": true} Ulteriore testo')).toEqual({ ok: true });
  });

  it('skips invalid braces and parses a later valid object', () => {
    expect(parseModelJson('Before {placeholder}; result {"ok":true}')).toEqual({ ok: true });
  });

  it('prefers the final JSON result over echoed examples', () => {
    expect(parseModelJson('Esempio: {"ok":true}. Risultato: {"ok":false}')).toEqual({ ok: false });
  });

  it('reports Gemini quota errors with actionable retry timing', async () => {
      const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(
        JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED. Please retry in 1s.' } }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '1' } }
      )));
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('localStorage', {
        getItem: () => JSON.stringify({ apiKey: 'test-key', provider: 'gemini', model: 'gemini-2.5-flash' }),
        setItem: vi.fn()
      });
      try {
        await expect(testAiConnection()).rejects.toThrow(/limite di richieste.*tra 1 secondi/i);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.unstubAllGlobals();
      }
  });

  it('identifies repeated 503 responses as provider overload', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(
      JSON.stringify({ error: { message: 'The model is overloaded. Please try again later.' } }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    )));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({
        apiKey: 'test-key',
        provider: 'gemini',
        model: 'gemma-4-26b',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta'
      }),
      setItem: vi.fn()
    });
    try {
      const result = testAiConnection();
      const assertion = expect(result).rejects.toThrow(/temporaneamente sovraccarico.*CORS non risultano il problema/i);
      await vi.runAllTimersAsync();
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('reports long OpenAI rate-limit durations without retrying early', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(
      JSON.stringify({ error: { message: 'Rate limit exceeded. Please try again in 6m0.5s.' } }),
      { status: 429, headers: { 'Content-Type': 'application/json' } }
    )));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({
        apiKey: 'test-key',
        provider: 'openai',
        model: 'gpt-test',
        baseUrl: 'https://api.openai.com/v1'
      }),
      setItem: vi.fn()
    });
    try {
      await expect(testAiConnection()).rejects.toThrow(/OpenAI.*361 secondi/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fills omitted choice and world metadata without rejecting the narrative', () => {
    const result = normalizeTurnResult({
      narrative: 'Una scena abbastanza lunga da permettere al protagonista di prendere una decisione.',
      summary: 'La scena continua.',
      consequences: 'Il tempo passa.',
      choices: [{ id: 1, title: 'Avanza' }, {}, {}, {}],
      healthDelta: 0,
      hungerDelta: 1,
      thirstDelta: 2,
      inventory: [],
      location: 'Argine',
      locations: [{ id: 'argine', name: 'Argine' }],
      characters: [],
      events: [{ description: 'Una barca si avvicina.', importance: 'unknown' }],
      quests: [],
      relationships: {},
      facts: [{ text: 'Il ponte è chiuso.' }]
    }) as {
      choices: Array<Record<string, unknown>>;
      locations: Array<Record<string, unknown>>;
      events: Array<Record<string, unknown>>;
      facts: string[];
    };

    expect(result.choices).toHaveLength(4);
    expect(result.choices[0]).toMatchObject({ title: 'Avanza', description: expect.any(String), tone: 'neutro' });
    expect(result.locations[0]).toMatchObject({ description: expect.any(String), condition: 'Stato non specificato' });
    expect(result.events[0]).toMatchObject({ text: 'Una barca si avvicina.', importance: 'minor', persistent: false });
    expect(result.facts).toEqual(['Il ponte è chiuso.']);
  });

  it('keeps each AI turn context small and relevant', () => {
    const filler = 'Una lunga cronaca del delta che non è più necessaria al turno corrente.\n'.repeat(400);
    const state = {
      id: 'ada',
      version: 1,
      worldDocumentId: null,
      playerName: 'Ada',
      status: 'active',
      turn: 9,
      stats: { health: 90, hunger: 20, thirst: 10 },
      inventory: [{ id: 'canoe', name: 'Canoa', description: 'Canoa', function: 'Navigare', quantity: 1, condition: 80, special: null, limitation: 'Fragile', consumable: false }],
      location: 'Porto Sommerso',
      summary: 'Ada deve lasciare il porto prima della piena.',
      choices: [{ id: 1, title: 'Partire', description: 'Lascia il porto.', tone: 'cauto' }],
      history: Array.from({ length: 8 }, (_, index) => ({
        turn: index + 1,
        choice: `Scelta ${index + 1}`,
        narrative: filler,
        consequences: `Conseguenza lunga numero ${index + 1}. `.repeat(20),
        createdAt: new Date().toISOString()
      })),
      world: {
        locations: [{ id: 'porto', name: 'Porto Sommerso', description: 'Un porto del delta.', condition: 'Piena in arrivo' }],
        characters: [],
        events: Array.from({ length: 50 }, (_, index) => ({ id: `event-${index}`, turn: index, text: `Evento ${index}: ${filler}`, importance: 'minor' as const, persistent: true })),
        quests: [],
        relationships: {},
        facts: Array.from({ length: 50 }, (_, index) => `Fatto ${index}: ${filler}`)
      },
      deathCause: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    } satisfies GameState;
    const context = compactTurnContext(state, `Introduzione\n\n${filler}Parto\n\nIl Porto Sommerso sta per allagarsi.`, [], 1);
    const serialized = JSON.stringify(context);

    expect(serialized.length).toBeLessThan(10_000);
    expect(context.recentHistory).toHaveLength(2);
    expect(context.recentEvents).toHaveLength(4);
    expect(context.documentExcerpt).toContain('Porto Sommerso');
    expect(serialized).not.toContain('Scelta 1');
  });

  it('normalizes nested text values and valid inventory proposals', () => {
    const result = normalizeTurnResult({
      choices: [{ title: { text: 'Esplora' }, description: { text: 'Vai verso il segnale.' }, tone: { value: 'curioso' } }],
      inventory: [{ action: 'add', name: { text: 'Torcia' } }],
      relationships: { Mara: '5' },
      facts: []
    }) as { choices: Array<Record<string, unknown>>; inventory: unknown[]; relationships: Record<string, number> };

    expect(result.choices[0]).toMatchObject({ title: 'Esplora', description: 'Vai verso il segnale.', tone: 'curioso' });
    expect(result.inventory).toEqual([
      expect.objectContaining({ action: 'add', name: 'Torcia', quantity: 1, condition: 100 })
    ]);
    expect(result.relationships.Mara).toBe(5);
  });

  it('clamps out-of-range values and keeps inventory mutations by reference', () => {
    const current = {
      id: 'canteen', name: 'Borraccia', description: 'Acqua', function: 'Bere',
      quantity: 2, condition: 80, special: null, limitation: 'Va riempita', consumable: true
    };
    const result = normalizeTurnResult({
      narrative: '   ',
      summary: 'x',
      healthDelta: 100,
      inventory: [{ action: 'remove', id: 'canteen', quantity: 99 }],
      locations: [{ id: '', name: 'Argine' }],
      relationships: { Mara: 500 }
    }, [current]) as {
      narrative: string;
      summary: string;
      healthDelta: number;
      inventory: Array<Record<string, unknown>>;
      locations: Array<Record<string, unknown>>;
      relationships: Record<string, number>;
    };

    expect(result.narrative.length).toBeGreaterThanOrEqual(20);
    expect(result.summary.length).toBeGreaterThanOrEqual(10);
    expect(result.healthDelta).toBe(40);
    expect(result.inventory[0]).toMatchObject({ action: 'remove', id: 'canteen', name: 'Borraccia', quantity: 20 });
    expect(result.locations[0].id).toEqual(expect.any(String));
    expect(result.locations[0].id).not.toBe('');
    expect(result.relationships.Mara).toBe(100);
  });

  it('preserves known world metadata when an update only includes an id', () => {
    const world = {
      locations: [{ id: 'campanile', name: 'Campanile', description: 'Torre antica.', condition: 'Stabile' }],
      characters: [{ id: 'mara', name: 'Mara', description: 'Esploratrice.', status: 'alive' as const, attitude: 40, notes: 'Fiducia alta.' }],
      events: [],
      quests: [{ id: 'ponte', title: 'Il ponte', objective: 'Ripararlo.', status: 'completed' as const }],
      relationships: {},
      facts: []
    };
    const result = normalizeTurnResult({
      locations: [{ id: 'campanile' }],
      characters: [{ id: 'mara' }],
      quests: [{ id: 'ponte' }]
    }, [], world) as {
      locations: Array<Record<string, unknown>>;
      characters: Array<Record<string, unknown>>;
      quests: Array<Record<string, unknown>>;
    };

    expect(result.locations[0]).toMatchObject({ name: 'Campanile', condition: 'Stabile' });
    expect(result.characters[0]).toMatchObject({ name: 'Mara', status: 'alive', attitude: 40 });
    expect(result.quests[0]).toMatchObject({ title: 'Il ponte', status: 'completed' });
  });

  it('ignores null and array enum values in partial updates', () => {
    const current = {
      id: 'canteen', name: 'Borraccia', description: 'Acqua', function: 'Bere',
      quantity: 3, condition: 80, special: null, limitation: 'Va riempita', consumable: true
    };
    const world = {
      locations: [],
      characters: [{ id: 'mara', name: 'Mara', description: 'Esploratrice.', status: 'alive' as const, attitude: 40, notes: '' }],
      events: [],
      quests: [],
      relationships: {},
      facts: []
    };
    const result = normalizeTurnResult({
      inventory: [{ action: ['update'], id: 'canteen', quantity: null }, { action: 'update', id: 'canteen', quantity: null }],
      characters: [{ id: 'mara', status: null }]
    }, [current], world) as {
      inventory: Array<Record<string, unknown>>;
      characters: Array<Record<string, unknown>>;
    };

    expect(result.inventory).toHaveLength(1);
    expect(result.inventory[0]).toMatchObject({ quantity: 3, condition: 80 });
    expect(result.characters[0]).toMatchObject({ status: 'alive' });
  });

  it('preserves location and relationships while defaulting change quantities', () => {
    const current = {
      id: 'canteen', name: 'Borraccia', description: 'Acqua', function: 'Bere',
      quantity: 5, condition: 80, special: null, limitation: 'Va riempita', consumable: false
    };
    const world = {
      locations: [], characters: [], events: [], quests: [],
      relationships: { Mara: 60 }, facts: []
    };
    const result = normalizeTurnResult({
      location: null,
      inventory: [
        { action: 'remove', id: 'canteen', quantity: null },
        { action: 'add', id: 'canteen' }
      ],
      relationships: { Mara: null, Luca: {} }
    }, [current], world, 'Porto Sommerso') as {
      location: string;
      inventory: Array<Record<string, unknown>>;
      relationships: Record<string, number>;
    };

    expect(result.location).toBe('Porto Sommerso');
    expect(result.inventory.map((entry) => entry.quantity)).toEqual([1, 1]);
    expect(result.inventory.every((entry) => entry.consumable === false)).toBe(true);
    expect(result.relationships).toEqual({ Mara: 60 });
  });

  it('rejects coercive numbers and resolves nested ids before merging state', () => {
    const current = {
      id: 'canteen', name: 'Borraccia', description: 'Acqua', function: 'Bere',
      quantity: 5, condition: 80, special: null, limitation: 'Va riempita', consumable: true
    };
    const world = {
      locations: [],
      characters: [{ id: 'mara', name: 'Mara', description: 'Esploratrice.', status: 'alive' as const, attitude: 50, notes: 'Conosciuta' }],
      events: [],
      quests: [],
      relationships: {},
      facts: []
    };
    const result = normalizeTurnResult({
      inventory: [{ action: 'update', id: { text: 'canteen' }, quantity: [], condition: false }],
      characters: [{ id: { text: 'mara' }, attitude: [] }],
      quests: [{ id: 'phantom' }],
      relationships: { '   ': 12 }
    }, [current], world) as {
      inventory: Array<Record<string, unknown>>;
      characters: Array<Record<string, unknown>>;
      quests: unknown[];
      relationships: Record<string, number>;
    };

    expect(result.inventory[0]).toMatchObject({ id: 'canteen', name: 'Borraccia', quantity: 5, condition: 80 });
    expect(result.characters[0]).toMatchObject({ id: 'mara', name: 'Mara', status: 'alive', attitude: 50 });
    expect(result.quests).toEqual([]);
    expect(result.relationships).toEqual({});
  });

  it('preserves item metadata from malformed partial updates', () => {
    const current = {
      id: 'canteen', name: 'Borraccia', description: 'Contiene acqua pulita.', function: 'Bere durante il viaggio.',
      quantity: 5, condition: 80, special: 'Isolata', limitation: 'Va riempita.', consumable: false
    };
    const result = normalizeTurnResult({
      inventory: [{
        action: 'update', id: 'canteen', description: [], function: { invalid: true },
        special: [], limitation: []
      }]
    }, [current]) as { inventory: Array<Record<string, unknown>> };

    expect(result.inventory[0]).toMatchObject({
      name: 'Borraccia',
      description: 'Contiene acqua pulita.',
      function: 'Bere durante il viaggio.',
      special: 'Isolata',
      limitation: 'Va riempita.'
    });
  });
});
