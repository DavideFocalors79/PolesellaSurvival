import fs from 'node:fs/promises';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type { GameState, GameSummary } from '../shared/types.ts';

const dataDirectory = path.resolve(process.cwd(), 'data');
const databaseFile = path.join(dataDirectory, 'polesella.db');

export class LocalDatabase {
  private db: Database | null = null;
  private writing = Promise.resolve();

  async initialize(): Promise<void> {
    await fs.mkdir(dataDirectory, { recursive: true });
    const SQL: SqlJsStatic = await initSqlJs({
      locateFile: (file) => path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file)
    });
    let existing: Uint8Array | null = null;
    try {
      existing = new Uint8Array(await fs.readFile(databaseFile));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.db = existing ? new SQL.Database(existing) : new SQL.Database();
    this.database().exec(`
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        player_name TEXT NOT NULL,
        turn INTEGER NOT NULL,
        status TEXT NOT NULL,
        location TEXT NOT NULL,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS turn_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        narrative TEXT NOT NULL,
        choice_text TEXT,
        consequences TEXT,
        state_snapshot TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS world_documents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        page_count INTEGER NOT NULL,
        uploaded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turns_game ON turn_history(game_id, turn);
      CREATE INDEX IF NOT EXISTS idx_games_updated ON games(updated_at DESC);
    `);
    await this.persist();
  }

  private database(): Database {
    if (!this.db) throw new Error('Database non inizializzato');
    return this.db;
  }

  private run(sql: string, params: (string | number | null)[] = []): void {
    this.database().run(sql, params);
  }

  private persist(): Promise<void> {
    const bytes = this.database().export();
    const previous = this.writing;
    this.writing = previous.then(async () => {
      const temporary = `${databaseFile}.tmp`;
      await fs.writeFile(temporary, Buffer.from(bytes));
      await fs.rename(temporary, databaseFile);
    });
    return this.writing;
  }

  async saveGame(state: GameState): Promise<void> {
    this.run(
      `INSERT INTO games(id,player_name,turn,status,location,state_json,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         player_name=excluded.player_name,turn=excluded.turn,status=excluded.status,
         location=excluded.location,state_json=excluded.state_json,updated_at=excluded.updated_at`,
      [state.id, state.playerName, state.turn, state.status, state.location, JSON.stringify(state), state.updatedAt]
    );
    await this.persist();
  }

  async appendTurn(state: GameState, narrative: string, choice: string | null, consequences: string | null): Promise<void> {
    this.run(
      `INSERT INTO turn_history(game_id,turn,narrative,choice_text,consequences,state_snapshot,created_at)
       VALUES(?,?,?,?,?,?,?)`,
      [state.id, state.turn, narrative, choice, consequences, JSON.stringify(state), new Date().toISOString()]
    );
    await this.persist();
  }

  getGame(id: string): GameState | null {
    const statement = this.database().prepare('SELECT state_json FROM games WHERE id = ?');
    statement.bind([id]);
    const row = statement.step() ? statement.getAsObject() : null;
    statement.free();
    return row ? JSON.parse(String(row.state_json)) as GameState : null;
  }

  listGames(): GameSummary[] {
    const rows: Record<string, unknown>[] = [];
    const statement = this.database().prepare(
      'SELECT id,player_name,turn,status,location,updated_at FROM games ORDER BY updated_at DESC'
    );
    while (statement.step()) rows.push(statement.getAsObject());
    statement.free();
    return rows.map((row) => ({
      id: String(row.id),
      playerName: String(row.player_name),
      turn: Number(row.turn),
      status: row.status as GameSummary['status'],
      location: String(row.location),
      updatedAt: String(row.updated_at)
    }));
  }

  deleteGame(id: string): Promise<void> {
    this.run('DELETE FROM games WHERE id = ?', [id]);
    this.run('DELETE FROM turn_history WHERE game_id = ?', [id]);
    return this.persist();
  }

  saveDocument(id: string, name: string, text: string, pageCount: number): Promise<void> {
    this.run(
      `INSERT INTO world_documents(id,name,text,page_count,uploaded_at) VALUES(?,?,?,?,?)`,
      [id, name, text, pageCount, new Date().toISOString()]
    );
    return this.persist();
  }

  getDocument(id: string): string {
    const statement = this.database().prepare('SELECT text FROM world_documents WHERE id = ?');
    statement.bind([id]);
    const row = statement.step() ? statement.getAsObject() : null;
    statement.free();
    return row ? String(row.text) : '';
  }

  listDocuments(): { id: string; name: string; pageCount: number; uploadedAt: string }[] {
    const rows: { id: string; name: string; pageCount: number; uploadedAt: string }[] = [];
    const statement = this.database().prepare(
      'SELECT id,name,page_count,uploaded_at FROM world_documents ORDER BY uploaded_at DESC'
    );
    while (statement.step()) {
      const row = statement.getAsObject();
      rows.push({
        id: String(row.id),
        name: String(row.name),
        pageCount: Number(row.page_count),
        uploadedAt: String(row.uploaded_at)
      });
    }
    statement.free();
    return rows;
  }

  deleteDocument(id: string): Promise<void> {
    this.run('DELETE FROM world_documents WHERE id = ?', [id]);
    return this.persist();
  }
}

export const localDatabase = new LocalDatabase();
