import { describe, expect, it } from 'vitest';
import { qrMatrix } from './qr';

describe('DOC-01 QR', () => {
  it('genera una matriz cuadrada con los tres patrones de posición', () => {
    const m = qrMatrix('https://gpr.example/verificar-documento/71YV-1X8D-N7CN-BE19');
    const n = m.length; expect(n).toBeGreaterThanOrEqual(29); expect(m.every((r) => r.length === n)).toBe(true);
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) { expect(m[r][c]).toBe(true); expect(m[r + 6][c + 6]).toBe(true); expect(m[r + 1][c + 1]).toBe(false); expect(m[r + 3][c + 3]).toBe(true); }
  });
});
