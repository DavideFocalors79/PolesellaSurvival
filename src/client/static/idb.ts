import { createStore, del, get, keys, set } from 'idb-keyval';

const games = createStore('polesella-survival', 'games');
const documents = createStore('polesella-worlds', 'documents');

export async function allGames<T>(): Promise<T[]> {
  const ids = await keys(games);
  const values = await Promise.all(ids.map((id) => get<T>(id, games)));
  return values.filter((value) => value !== undefined) as T[];
}

export async function gameValue<T>(id: string): Promise<T | undefined> {
  return get<T>(id, games);
}

export async function saveGameValue<T extends { id: string }>(value: T): Promise<void> {
  await set(value.id, value, games);
}

export async function removeGameValue(id: string): Promise<void> {
  await del(id, games);
}

export async function allDocuments<T>(): Promise<T[]> {
  const ids = await keys(documents);
  const values = await Promise.all(ids.map((id) => get<T>(id, documents)));
  return values.filter((value) => value !== undefined) as T[];
}

export async function documentValue<T>(id: string): Promise<T | undefined> {
  return get<T>(id, documents);
}

export async function saveDocumentValue<T extends { id: string }>(value: T): Promise<void> {
  await set(value.id, value, documents);
}

export async function removeDocumentValue(id: string): Promise<void> {
  await del(id, documents);
}
