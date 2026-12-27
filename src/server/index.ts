import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { localDatabase } from './database.ts';
import { createGame, exportSave, importSave, manualSave, playTurn } from './game.ts';
import { importWorldPdf } from './pdf.ts';
import { publicConfig, readConfig, updateConfig } from './config.ts';

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const port = Number(process.env.PORT || 3010);

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.get('/api/health', (_request, response) => response.json({ ok: true, application: 'Polesella Survival' }));

app.get('/api/config', async (_request, response) => response.json(publicConfig(await readConfig())));
app.put('/api/config', async (request, response) => {
  const config = await updateConfig(request.body);
  response.json(config);
});

app.get('/api/world-documents', (_request, response) => response.json(localDatabase.listDocuments()));
app.post('/api/world-documents', upload.single('pdf'), async (request, response) => {
  if (!request.file) throw new Error('Nessun PDF ricevuto');
  response.status(201).json(await importWorldPdf(request.file));
});
app.delete('/api/world-documents/:id', async (request, response) => {
  await localDatabase.deleteDocument(String(request.params.id));
  response.status(204).end();
});

app.get('/api/games', (_request, response) => response.json(localDatabase.listGames()));
app.get('/api/games/:id', (request, response) => {
  const game = localDatabase.getGame(String(request.params.id));
  if (!game) return response.status(404).json({ error: 'Partita non trovata' });
  return response.json(game);
});
app.post('/api/games', async (request, response) => response.status(201).json(await createGame(request.body)));
app.post('/api/games/:id/turns', async (request, response) => {
  const { choiceId } = z.object({ choiceId: z.number().int().min(1).max(4) }).parse(request.body);
  response.json(await playTurn(String(request.params.id), choiceId));
});
app.post('/api/games/:id/save', async (request, response) => response.json(await manualSave(String(request.params.id))));
app.delete('/api/games/:id', async (request, response) => {
  await localDatabase.deleteGame(String(request.params.id));
  response.status(204).end();
});
app.get('/api/games/:id/export', (request, response) => {
  const state = localDatabase.getGame(String(request.params.id));
  if (!state) return response.status(404).json({ error: 'Partita non trovata' });
  response.attachment(`polesella-${state.playerName}-${state.turn}.json`).json(exportSave(state));
});
app.post('/api/games/import', async (request, response) => response.status(201).json(await importSave(request.body)));

const clientDirectory = path.resolve(process.cwd(), 'dist', 'client');
app.use(express.static(clientDirectory));
app.get(/.*/, (_request, response) => response.sendFile(path.join(clientDirectory, 'index.html')));

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  console.error(error);
  if (error instanceof z.ZodError) {
    return response.status(400).json({ error: 'Dati non validi', details: error.flatten() });
  }
  if (error instanceof multer.MulterError) return response.status(400).json({ error: error.message });
  const message = error instanceof Error ? error.message : 'Errore interno';
  return response.status(400).json({ error: message });
});

await localDatabase.initialize();
app.listen(port, '127.0.0.1', () => {
  console.log(`Polesella Survival disponibile su http://127.0.0.1:${port}`);
});
