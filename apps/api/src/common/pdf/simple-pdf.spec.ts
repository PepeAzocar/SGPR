import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildPdf, htmlToText } from './simple-pdf.js';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('simple-pdf (GPR-GD)', () => {
  it('genera un PDF válido con cabecera, xref y fin de archivo', () => {
    const pdf = buildPdf({ title: 'Contrato de trabajo', lines: ['Cláusula primera: jornada.', { text: 'Total', bold: true }] });
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Type /Catalog');
    expect(text).toContain('xref');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('es determinista: el mismo contenido produce el mismo SHA-256', () => {
    const input = { title: 'Liquidación 2026-10', lines: ['Sueldo base: $ 900.000', 'Líquido: $ 750.000'] };
    expect(sha(buildPdf(input))).toBe(sha(buildPdf(input)));
    expect(sha(buildPdf(input))).not.toBe(sha(buildPdf({ ...input, lines: ['Sueldo base: $ 900.001'] })));
  });

  it('codifica tildes y ñ en WinAnsi y escapa paréntesis', () => {
    const text = buildPdf({ title: 'Año', lines: ['Peñalolén (Región)'] }).toString('latin1');
    expect(text).toContain('Pe\u00f1alol\u00e9n \\(Regi\u00f3n\\)');
  });

  it('pagina el contenido largo y marca la simulación en todas las páginas', () => {
    const lines = Array.from({ length: 140 }, (_, i) => `Línea ${i + 1}`);
    const text = buildPdf({ title: 'Largo', lines, watermark: 'SIMULACION - SIN VALIDEZ JURIDICA' }).toString('latin1');
    const pages = (text.match(/\/Type \/Page /g) ?? []).length;
    expect(pages).toBeGreaterThan(1);
    expect((text.match(/SIMULACION - SIN VALIDEZ JURIDICA/g) ?? []).length).toBe(pages);
  });

  it('convierte el HTML de plantillas en texto con párrafos', () => {
    const t = htmlToText('<h1>CONTRATO</h1><p>Entre <b>Imaginadem&nbsp;SpA</b> y Jos&eacute;</p><ul><li>uno</li><li>dos</li></ul>');
    expect(t.split('\n').filter(Boolean)).toEqual(['CONTRATO', 'Entre Imaginadem SpA y José', '- uno', '- dos']);
    expect(t).not.toMatch(/- uno\n\n- dos/);
  });
});
