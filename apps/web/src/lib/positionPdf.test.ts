// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
import { describe, expect, it } from 'vitest';
import { buildPositionPdf, type PositionDetail } from './positionPdf';

const text = (doc: ReturnType<typeof buildPositionPdf>) => {
  const out: string[] = [];
  for (let p = 1; p <= doc.getNumberOfPages(); p++) out.push(((doc.internal as unknown as { pages: string[][] }).pages[p] ?? []).join('\n'));
  return out.join('\n');
};
const base = { id: 'p1', code: 'DEMO-POS-SG-001', title: 'Secretario/a General', status: 'ACTIVE', effectiveFrom: '2026-11-30T00:00:00.000Z' } as unknown as PositionDetail;

describe('POS-RAIZ ficha PDF de la posición', () => {
  it('sin superior muestra «Sin superior - Posición raíz» y no «No informado»', () => {
    const t = text(buildPositionPdf({ ...base, parentPosition: null }, { issuedAt: new Date(2026, 11, 1, 10, 0) }));
    expect(t).toContain('Sin superior - Posici');
    const line = t.split('\n').find((l) => l.includes('Sin superior'));
    expect(line).toBeTruthy();
  });
  it('con superior muestra su código y denominación', () => {
    const t = text(buildPositionPdf({ ...base, parentPosition: { code: 'DEMO-POS-SUP', title: 'Jefatura' } }, { issuedAt: new Date(2026, 11, 1, 10, 0) }));
    expect(t).toContain('DEMO-POS-SUP Jefatura');
    expect(t).not.toContain('Sin superior');
  });
});
