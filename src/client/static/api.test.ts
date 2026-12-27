import { describe, expect, it } from 'vitest';
import { isLikelyPdf } from './api.ts';

describe('mobile PDF selection', () => {
  it('accepts PDFs when mobile browsers omit the MIME type', () => {
    expect(isLikelyPdf({ name: 'Polesella_Survival.pdf', type: '' })).toBe(true);
    expect(isLikelyPdf({ name: 'POLESELLA.PDF', type: 'application/octet-stream' })).toBe(true);
  });

  it('rejects non-PDF files without a PDF MIME type', () => {
    expect(isLikelyPdf({ name: 'screenshot.png', type: 'image/png' })).toBe(false);
  });

  it('accepts an explicitly identified PDF regardless of its local filename', () => {
    expect(isLikelyPdf({ name: 'documento', type: 'application/pdf' })).toBe(true);
  });
});
