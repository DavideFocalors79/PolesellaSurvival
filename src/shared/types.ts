export type Stats = { health: number; hunger: number; thirst: number };
export type Choice = { id: number; title: string; description: string; tone: string };
export type InventoryItem = {
  id: string;
  name: string;
  description: string;
  function: string;
  quantity: number;
  condition: number;
  special: string | null;
  limitation: string | null;
  consumable: boolean;
};
export type KnownCharacter = {
  id: string;
  name: string;
  description: string;
  status: 'alive' | 'dead' | 'missing' | 'unknown';
  attitude: number;
  notes: string;
};
export type KnownLocation = {
  id: string;
  name: string;
  description: string;
  condition: string;
};
export type Quest = {
  id: string;
  title: string;
  objective: string;
  status: 'active' | 'completed' | 'failed' | 'abandoned';
};
export type HistoryEntry = {
  turn: number;
  narrative: string;
  choice: string | null;
  consequences: string | null;
  createdAt: string;
};
export type WorldEvent = {
  id: string;
  turn: number;
  text: string;
  importance: 'minor' | 'important' | 'critical';
  persistent: boolean;
};
export type GameState = {
  id: string;
  version: 1;
  worldDocumentId: string | null;
  campaignId?: string;
  campaignName?: string;
  campaignCharacterIds?: string[];
  campaignActiveIndex?: number;
  playerName: string;
  status: 'active' | 'dead';
  turn: number;
  stats: Stats;
  inventory: InventoryItem[];
  location: string;
  summary: string;
  choices: Choice[];
  history: HistoryEntry[];
  world: {
    locations: KnownLocation[];
    characters: KnownCharacter[];
    events: WorldEvent[];
    quests: Quest[];
    relationships: Record<string, number>;
    facts: string[];
  };
  deathCause: string | null;
  createdAt: string;
  updatedAt: string;
};
export type GameSummary = Pick<GameState, 'id' | 'playerName' | 'turn' | 'status' | 'location' | 'updatedAt'> & {
  campaignId?: string;
  campaignName?: string;
  characterCount?: number;
};
export type AiConfigPublic = {
  configured: boolean;
  provider: 'openai' | 'compatible' | 'gemini';
  baseUrl: string;
  model: string;
  keyHint: string;
};
export type InventoryProposal = InventoryItem & { action: 'add' | 'remove' | 'update' };
export type AiTurnResult = {
  narrative: string;
  consequences: string;
  summary: string;
  choices: Choice[];
  healthDelta: number;
  hungerDelta: number;
  thirstDelta: number;
  inventory: InventoryProposal[];
  location: string;
  locations: KnownLocation[];
  characters: KnownCharacter[];
  events: Omit<WorldEvent, 'id' | 'turn'>[];
  quests: Quest[];
  relationships: Record<string, number>;
  facts: string[];
};
export type CharacterSeed = { playerName: string; itemOne: string; itemTwo: string };
export type NewGameRequest = CharacterSeed & { worldDocumentId?: string; characters?: CharacterSeed[]; campaignName?: string };
export type SaveExport = { format: 'polesella-save'; exportedAt: string; game: GameState; campaignGames?: GameState[] };
