// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
import { describe, expect, it } from 'vitest';
import { buildListPdf, translateTech, type PdfColumn } from './listPdf';

const cols: PdfColumn[] = ['Código', 'Denominación', 'Descripción', 'Competencias', 'Requisitos', 'Desde', 'Estado']
  .map((h, i) => ({ header: h, accessor: (r) => String((r as string[])[i] ?? '') }));
const long = 'Planifica, coordina y supervisa las actividades del área según la normativa vigente. ';
const row = (n: number, size = 1) => [`C${n}`, `Cargo ${n}`, long.repeat(size), 'COMP-1, COMP-2', 'TIT-1', '01-01-2026', n % 2 ? 'ACTIVE' : 'INACTIVE'];
const text = (doc: ReturnType<typeof buildListPdf>) => {
  const pages: string[] = [];
  for (let p = 1; p <= doc.getNumberOfPages(); p++) {
    doc.setPage(p);
    pages.push(((doc.internal as unknown as { pages: string[][] }).pages[p] ?? []).join('\n'));
  }
  return pages;
};

describe('PDF-01 generador común de listados', () => {
  it('traduce estados técnicos solo cuando la celda es el código', () => {
    expect(translateTech('ACTIVE')).toBe('Activo');
    expect(translateTech('INACTIVE')).toBe('Inactivo');
    expect(translateTech('ACTIVE PARCIAL')).toBe('ACTIVE PARCIAL');
  });
  it('más de 100 registros: paginación, encabezado repetido, numeración y orientación horizontal', () => {
    const doc = buildListPdf('Mantenedor de Cargos', cols, Array.from({ length: 150 }, (_, i) => row(i, 2)), { company: 'Empresa Demo' });
    expect(doc.internal.pageSize.getWidth()).toBeGreaterThan(doc.internal.pageSize.getHeight());
    const pages = text(doc);
    expect(pages.length).toBeGreaterThan(3);
    pages.forEach((p, i) => {
      expect(p).toContain('(Denominaci');
      expect(p).toContain(`(Página ${i + 1} de ${pages.length})`);
      expect(p).toContain('(Empresa Demo)');
    });
    expect(pages[0]).toContain('Total: 150 registro');
    expect(pages.join('')).toContain('(Activo)');
    expect(pages.join('')).not.toContain('(ACTIVE)');
  });
  it('un registro más largo que una página continúa de forma controlada', () => {
    const pages = text(buildListPdf('Mantenedor de Cargos', cols, [row(1), row(2, 120), row(3)]));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[1]).toContain('continuaci');
    expect(pages[0]).toContain('continúa en la página siguiente');
  });
  it('detalle: una ficha por registro con todos los campos; lista corta en vertical; filtros en el membrete', () => {
    const doc = buildListPdf('Bancos', cols.slice(0, 3), [row(1), row(2)], { mode: 'detalle', filters: ['Estado: Activos'] });
    expect(doc.internal.pageSize.getWidth()).toBeLessThan(doc.internal.pageSize.getHeight());
    const all = text(doc).join('');
    expect(all).toContain('Listado detallado');
    expect(all).toContain('Filtros aplicados: Estado: Activos');
    expect(buildListPdf('Bancos', cols.slice(0, 2), [row(1)]).internal.pageSize.getWidth()).toBeLessThan(700);
  });
});
