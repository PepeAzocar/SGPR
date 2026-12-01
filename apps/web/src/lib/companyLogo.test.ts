// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
import { describe, expect, it } from 'vitest';
import { drawLogo, fitBox, logoFileError, logoHeaderHtml } from './companyLogo';
import { buildListPdf } from './listPdf';

describe('LOGO-01 logotipo corporativo en el navegador', () => {
  it('valida formato y tamaño antes de enviar (la API valida el contenido real)', () => {
    expect(logoFileError({ name: 'logo.png', size: 1000, type: 'image/png' })).toBeNull();
    expect(logoFileError({ name: 'logo.JPEG', size: 1000, type: 'image/jpeg' })).toBeNull();
    expect(logoFileError({ name: 'logo.webp', size: 1000, type: 'image/webp' })).toBeNull();
    expect(logoFileError({ name: 'logo.svg', size: 1000, type: 'image/svg+xml' })).toMatch(/Formato no admitido/);
    expect(logoFileError({ name: 'logo.png', size: 3 * 1024 * 1024, type: 'image/png' })).toMatch(/2 MB/);
    expect(logoFileError({ name: 'logo.png', size: 10, type: 'text/html' })).toMatch(/no admitido/);
  });
  it('conserva las proporciones al dibujar (sin deformar)', () => {
    const sq = fitBox(1000, 1000, 130, 44), wide = fitBox(900, 100, 130, 44);
    expect(sq.w).toBeCloseTo(44); expect(sq.h).toBeCloseTo(44);
    expect(wide.w / wide.h).toBeCloseTo(9); expect(wide.w).toBeLessThanOrEqual(130);
    const calls: number[][] = [];
    const h = drawLogo({ addImage: (_d, _f, x, y, w, hh) => calls.push([x, y, w, hh]) }, { data: 'x', original: 'x', width: 400, height: 100 }, 500, 10, 120, 40, 'right');
    expect(calls[0]).toEqual([380, 10, 120, 30]); expect(h).toBe(30);
    expect(drawLogo({ addImage: () => calls.push([0]) }, null, 0, 0, 10, 10)).toBe(0);
  });
  it('encabezado HTML: imagen proporcional; sin logotipo, nada', () => {
    expect(logoHeaderHtml(null, 'x')).toBe('');
    const h = logoHeaderHtml({ data: 'd', original: 'data:image/png;base64,AAA', width: 10, height: 10 }, 'Empresa "A"');
    expect(h).toContain('object-fit:contain'); expect(h).toContain('alt="Empresa A"');
  });
  it('listado PDF: logotipo en la primera página solo si se entrega', () => {
    const cols = [{ header: 'Código', accessor: (r: unknown) => String(r) }];
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const withLogo = buildListPdf('Cargos', cols, ['A', 'B'], { company: 'Empresa', logo: { data: png, width: 1, height: 1 } });
    const without = buildListPdf('Cargos', cols, ['A', 'B'], { company: 'Empresa', logo: null });
    const raw = (d: ReturnType<typeof buildListPdf>) => d.output();
    expect(raw(withLogo)).toContain('/Subtype /Image');
    expect(raw(without)).not.toContain('/Subtype /Image');
  });
});
