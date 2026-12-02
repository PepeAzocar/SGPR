import { describe, expect, it } from 'vitest';
import { qrMatrix } from './qr';

describe('DOC-01 QR', () => {
  it('genera una matriz cuadrada con los tres patrones de posición', () => {
    const m = qrMatrix('https://gpr.example/verificar-documento/71YV-1X8D-N7CN-BE19');
    const n = m.length; expect(n).toBeGreaterThanOrEqual(29); expect(m.every((r) => r.length === n)).toBe(true);
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) { expect(m[r][c]).toBe(true); expect(m[r + 6][c + 6]).toBe(true); expect(m[r + 1][c + 1]).toBe(false); expect(m[r + 3][c + 3]).toBe(true); }
  });
});

import { publicVerifyBaseUrl } from './positionPdf';
describe('DOC-01 dirección pública del QR', () => {
  it('se configura por ambiente y, sin configurar, usa el origen de emisión', () => {
    expect(publicVerifyBaseUrl({ VITE_PUBLIC_BASE_URL: 'https://gpr.empresa.cl/' }, 'http://localhost:5173')).toBe('https://gpr.empresa.cl');
    expect(publicVerifyBaseUrl({}, 'http://localhost:5173')).toBe('http://localhost:5173');
    expect(publicVerifyBaseUrl({ VITE_PUBLIC_BASE_URL: '  ' }, 'https://gpr.interno')).toBe('https://gpr.interno');
  });
});
