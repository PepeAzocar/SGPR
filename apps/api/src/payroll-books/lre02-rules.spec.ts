import { describe, expect, it } from 'vitest';
import { LRE_CATALOG_V8 } from './lre-catalog-v8.js';
import {
  DEFAULT_MAPPING, buildLreFile, computeTotals, encodeAnsi, headerOf, incidentEffect, locationIssues, mappingFor, mappingIssues, parseLreFile, regionOfCommune, totalsConsistency, validateRow, type LreCatalog,
} from './lre-rules.js';

const cat = LRE_CATALOG_V8 as unknown as LreCatalog;

describe('LRE-02 · conceptos sin clasificación oficial', () => {
  it('los tres aportes de la Ley 21.735 quedan PENDIENTES y separados del SIS (4155)', () => {
    for (const c of ['APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP']) {
      const m = mappingFor(DEFAULT_MAPPING, c)!;
      expect(m.treatment).toBe('PENDIENTE');
      expect(m.lreCode).toBeUndefined();
    }
    expect(mappingFor(DEFAULT_MAPPING, 'SIS_EMPLEADOR')!.lreCode).toBe(4155);
  });
  it('agrupar un aporte de la Ley 21.735 en 4155 se rechaza', () => {
    const bad = DEFAULT_MAPPING.map((e) => (e.concept === 'APORTE_21735_CEV' ? { ...e, treatment: 'CODIGO' as const, lreCode: 4155 } : e));
    expect(mappingIssues(bad, cat).join()).toMatch(/APORTE_21735_CEV: no puede informarse en 4155/);
  });
  it('SIN_2200 (y toda cuota SIN_*) se clasifica como cuota sindical 3171 a 3180', () => {
    expect(mappingFor(DEFAULT_MAPPING, 'SIN_2200')!.treatment).toBe('CUOTA_SINDICAL');
  });
  it('efecto en la exportación: aporte sin código no bloquea; descuento sin código o RUT sindical inválido bloquea', () => {
    expect(incidentEffect('SIN_CODIGO_OFICIAL', true).blocking).toBe(false);
    expect(incidentEffect('SIN_CODIGO_OFICIAL', true).effect).toMatch(/5410/);
    expect(incidentEffect('SIN_MAPEO', false).blocking).toBe(true);
    expect(incidentEffect('RUT_SINDICAL_INVALIDO', false).blocking).toBe(true);
  });
  it('un RUT sindical de 5 caracteres no es válido para 1171 (aunque su dígito verificador cuadre)', () => {
    expect(validateRow({ 1171: '100-7' }, cat).some((i) => i.code === 1171)).toBe(true);
  });
});

describe('LRE-02 · región y comuna de prestación', () => {
  it('la región se deduce del código de comuna, con las regiones creadas después (XIV, XV, XVI)', () => {
    expect(regionOfCommune(13123)).toBe(13); // Providencia
    expect(regionOfCommune(13101)).toBe(13); // Santiago
    expect(regionOfCommune(8401)).toBe(16); // Chillán
    expect(regionOfCommune(10501)).toBe(14); // Valdivia
    expect(regionOfCommune(15101)).toBe(15); // Arica
    expect(regionOfCommune(1301)).toBe(15); // Putre
    expect(regionOfCommune(8101)).toBe(8); // Concepción
    expect(regionOfCommune(5109)).toBe(5); // Viña del Mar
  });
  it('rechaza comunas que no pertenecen a la región o fuera de la Tabla N°4', () => {
    expect(locationIssues(13, 13123, cat)).toEqual([]);
    expect(locationIssues(5, 13123, cat).join()).toMatch(/no pertenece a la región 5/);
    expect(locationIssues(13, 99999, cat).join()).toMatch(/Tabla N°4/);
    expect(locationIssues(null, null, cat)).toHaveLength(2);
  });
  it('todas las comunas de la Tabla N°4 caen en una región de la Tabla N°3', () => {
    for (const c of Object.keys(cat.tables.COMUNA)) expect(String(regionOfCommune(Number(c))) in cat.tables.REGION, c).toBe(true);
  });
});

describe('LRE-02 · archivo: exportación e importación local', () => {
  const row = (rut: string, extra: Record<number, number> = {}) => {
    const v = computeTotals({ 2101: 1000000, 3141: 114400, 3143: 70000, 3151: 6000, 3161: 0, 4152: 9300, 4155: 18800, ...extra }, cat);
    return { 1101: rut, 1102: '01/01/2020', 1105: 13, 1106: 13123, 1170: 1, 1146: 0, 1107: 101, 1108: 0, 1109: 0, 1141: 14, 1142: 0, 1143: 102, 1151: 1, 1110: 1, 1152: 1, 1115: 30, 1118: 0, 1155: 0, 1157: 0, 1131: 0, ...v };
  };
  const file = encodeAnsi(buildLreFile([row('11111111-1'), row('22222222-2', { 2102: 50000 })], cat));
  it('el archivo generado se vuelve a leer sin errores de estructura (encabezados, orden, columnas, CRLF, sin BOM)', () => {
    const p = parseLreFile(file, cat);
    expect(p.issues).toEqual([]);
    expect(p.rows).toHaveLength(2);
    expect(p.header).toEqual(cat.fields.map((f) => headerOf(f, cat)));
    expect(p.rows[1][2102]).toBe('50000');
  });
  it('las filas importadas pasan las validaciones de forma y la cuadratura interna', () => {
    for (const r of parseLreFile(file, cat).rows) {
      const vals: Record<number, string | null> = {}; for (const [k, v] of Object.entries(r)) vals[Number(k)] = v === '' ? null : v;
      expect(validateRow(vals, cat)).toEqual([]);
      const n: Record<number, number> = {}; for (const [k, v] of Object.entries(r)) n[Number(k)] = Number(v || 0);
      expect(totalsConsistency(n)).toEqual([]);
    }
  });
  it('detecta columnas desordenadas, filas incompletas, BOM y saltos LF', () => {
    const text = file.toString('latin1').split('\r\n');
    const h = text[0].split(';'); [h[0], h[1]] = [h[1], h[0]];
    const swapped = Buffer.from([h.join(';'), ...text.slice(1)].join('\r\n'), 'latin1');
    expect(parseLreFile(swapped, cat).issues.join()).toMatch(/Columna 1/);
    const short = Buffer.from([text[0], text[1].split(';').slice(0, 10).join(';'), ''].join('\r\n'), 'latin1');
    expect(parseLreFile(short, cat).issues.join()).toMatch(/Fila 2: 10 columnas/);
    expect(parseLreFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), file]), cat).issues.join()).toMatch(/BOM/);
    expect(parseLreFile(Buffer.from(file.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'), cat).issues.join()).toMatch(/CRLF/);
  });
  it('la cuadratura interna detecta totales alterados', () => {
    const v = row('11111111-1') as unknown as Record<number, number>;
    expect(totalsConsistency({ ...v, 5501: (v[5501] as number) + 1 })).toEqual(['5501 ≠ 5201 − 5301']);
  });
});
