import { randomUUID } from 'node:crypto';
import pdf from 'pdf-parse';
import { localDatabase } from './database.ts';

const maximumPdfBytes = 20 * 1024 * 1024;

export async function importWorldPdf(file: Express.Multer.File) {
  if (file.size > maximumPdfBytes) throw new Error('Il PDF supera il limite di 20 MB');
  if (!file.originalname.toLowerCase().endsWith('.pdf') || file.mimetype !== 'application/pdf') {
    throw new Error('Carica un file PDF valido');
  }
  const result = await pdf(file.buffer);
  const text = result.text.replace(/\u0000/g, '').trim();
  if (text.length < 20) throw new Error('Il PDF non contiene testo leggibile');
  const id = randomUUID();
  await localDatabase.saveDocument(id, file.originalname, text.slice(0, 500_000), result.numpages);
  return { id, name: file.originalname, pageCount: result.numpages };
}
