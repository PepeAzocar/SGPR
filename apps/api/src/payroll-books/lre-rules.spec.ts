import { describe, expect, it } from 'vitest';
import { LRE_CATALOG_V8 } from './lre-catalog-v8.js';
import { DEFAULT_MAPPING, buildLreFile, causeCode, computeTotals, dmy, encodeAnsi, headerOf, lreFileName, lreRut, mappingFor, mappingIssues, tableCodeByName, toLreAmount, validateRow, workdayCode, type LreCatalog } from './lre-rules.js';
import { classifyAccess } from '../privacy/privacy-rules.js';
import { renderBook } from './lre-render.js';

const cat = LRE_CATALOG_V8 as unknown as LreCatalog;
const code = (c: number) => cat.fields.find((f) => f.code === c)!;

describe('catálogo oficial DT (Manual v8.0)', () => {
  it('147 campos en los cinco grupos, con tipos, tamaños y obligatoriedad del Anexo N°1', () => {
    expect(cat.fields).toHaveLength(147);
    const by = (g: string) => cat.fields.filter((f) => f.group === g).length;
    expect([by('IDENTIFICACION'), by('HABERES'), by('DESCUENTOS'), by('APORTES'), by('TOTALES')]).toEqual([40, 49, 37, 6, 15]);
    expect(code(1101)).toMatchObject({ required: true, size: 10 });
    expect(code(1103)).toMatchObject({ required: false, type: 'date' });
    expect(code(2101)).toMatchObject({ required: true, subgroup: 'IMPONIBLE_TRIBUTABLE' });
    expect(code(2311).subgroup).toBe('NO_IMPONIBLE_NO_TRIBUTABLE');
    expect(code(3141).required && code(3143).required && code(3161).required && code(4152).required && code(4155).required).toBe(true);
    expect(code(1132).decimal && code(1115).decimal).toBe(true);
  });
  it('tablas de validación oficiales', () => {
    expect(Object.keys(cat.tables.COMUNA).length).toBeGreaterThanOrEqual(346);
    expect(cat.tables.COMUNA['13101']).toBe('Santiago');
    expect(Object.keys(cat.tables.IPS)).toHaveLength(111);
    expect(cat.tables.AFP['103']).toBe('Modelo');
    expect(cat.tables.SALUD['102']).toBe('Fonasa');
    expect(cat.tables.CAUSAL['18']).toMatch(/161/);
  });
});

describe('formatos', () => {
  it('RUT sin puntos, con guion y dígito verificador', () => {
    expect(lreRut('12.345.678-5')).toBe('12345678-5');
    expect(lreRut('9876545k')).toBe('9876545-K');
    expect(lreRut('12345678-9')).toBeNull();
    expect(lreRut('012345678-5')).toBe('12345678-5');
  });
  it('fechas dd/mm/aaaa', () => expect(dmy('2026-11-30')).toBe('30/11/2026'));
  it('montos enteros: se redondea e informa', () => { expect(toLreAmount(1000.4)).toEqual({ value: 1000, rounded: true }); expect(toLreAmount(1000)).toEqual({ value: 1000, rounded: false }); });
  it('instituciones por nombre en las tablas oficiales', () => {
    expect(tableCodeByName(cat.tables.AFP, 'AFP Habitat')).toBe('14');
    expect(tableCodeByName(cat.tables.AFP, 'PlanVital')).toBe('11');
    expect(tableCodeByName(cat.tables.AFP, 'ProVida')).toBe('6');
    expect(tableCodeByName(cat.tables.SALUD, 'Nueva Masvida')).toBe('43');
    expect(tableCodeByName(cat.tables.SALUD, 'Banmédica')).toBe('3');
    expect(tableCodeByName(cat.tables.AFP, 'Inexistente')).toBeNull();
    expect(tableCodeByName(cat.tables.AFP, 'Plan Vital')).toBe('11');
    expect(tableCodeByName(cat.tables.SALUD, 'FONASA')).toBe('102');
    expect(tableCodeByName(cat.tables.SALUD, 'Isapre Banmédica')).toBe('3');
  });
  it('jornada', () => { expect(workdayCode(45, false).code).toBe(101); expect(workdayCode(20, false).code).toBe(201); expect(workdayCode(45, true).code).toBe(701); });
  it('causales GPR → Tabla N°1; sin equivalente no se fuerza', () => { expect(causeCode('161_1')).toBe(18); expect(causeCode('CAUSAL:159_2')).toBe(4); expect(causeCode('160')).toBeNull(); expect(causeCode('DOC_72')).toBeNull(); });
});

describe('totales del Suplemento (Cód 5xxx)', () => {
  const t = computeTotals({ 2101: 1_000_000, 2106: 200_000, 2301: 50_000, 2311: 20_000, 2201: 30_000, 2417: 10_000, 2314: 500_000, 3141: 110_000, 3143: 70_000, 3144: 15_000, 3151: 6_000, 3161: 9_000, 3164: 4_000, 3186: 80_000, 3171: 12_000, 4151: 24_000, 4152: 9_300, 4155: 15_000 }, cat);
  it('haberes por subcategoría y total', () => { expect(t[5210]).toBe(1_200_000); expect(t[5220]).toBe(30_000); expect(t[5230]).toBe(570_000); expect(t[5240]).toBe(10_000); expect(t[5201]).toBe(1_810_000); });
  it('descuentos: 3164 es informativo y no suma', () => { expect(t[5301]).toBe(302_000); expect(t[5361]).toBe(9_000); expect(t[5341]).toBe(201_000); expect(t[5302]).toBe(302_000 - 9_000 - 201_000); });
  it('aportes, líquido e indemnizaciones', () => { expect(t[5410]).toBe(48_300); expect(t[5501]).toBe(1_810_000 - 302_000); expect(t[5502]).toBe(510_000); expect(t[5564]).toBe(10_000); expect(t[5565]).toBe(500_000); });
});

describe('validaciones de forma', () => {
  const ok = (extra: Record<number, string | number | null> = {}) => ({ 1101: '12345678-5', 1102: '01/01/2020', 1105: 13, 1106: 13101, 1170: 1, 1146: 0, 1107: 101, 1108: 0, 1109: 0, 1141: 14, 1142: 0, 1143: 102, 1151: 1, 1110: 0, 1152: 1, 1115: 30, 1118: 0, 1155: 0, 1157: 0, 1131: 0, ...computeTotals({ 2101: 500_000, 3141: 55_000, 3143: 35_000, 3161: 0, 4152: 4_650, 4155: 7_500 }, cat), ...extra });
  it('fila completa sin errores', () => expect(validateRow(ok(), cat)).toEqual([]));
  it('obligatorios, tablas, montos negativos, RUT y fechas', () => {
    const issues = validateRow(ok({ 1143: 777, 2101: -5, 1102: '2020-01-01', 1101: '1-1', 1152: null }), cat).map((i) => i.code);
    expect(issues).toEqual(expect.arrayContaining([1143, 2101, 1102, 1101, 1152]));
  });
  it('fecha de término exige causal y viceversa', () => {
    expect(validateRow(ok({ 1103: '30/11/2026' }), cat).some((i) => i.code === 1104)).toBe(true);
    expect(validateRow(ok({ 1103: '30/11/2026', 1104: 18 }), cat)).toEqual([]);
  });
  it('cuota sindical exige el RUT de la organización', () => expect(validateRow(ok({ 3171: 1000 }), cat).some((i) => i.code === 1171)).toBe(true));
  it('días con decimales usan coma', () => { expect(validateRow(ok({ 1115: '15,5' }), cat)).toEqual([]); expect(validateRow(ok({ 1115: '15.5' }), cat).length).toBe(1); });
});

describe('archivo oficial', () => {
  it('todas las columnas del formato, en orden, con encabezado y punto y coma', () => {
    const text = buildLreFile([{ 1101: '12345678-5', 2101: 500000 }], cat);
    const [h, l] = text.split('\r\n');
    expect(h.split(';')).toHaveLength(147);
    expect(h.startsWith(headerOf(code(1101), cat))).toBe(true);
    expect(l.split(';')).toHaveLength(147);
    expect(l.split(';')[0]).toBe('12345678-5');
  });
  it('codificación ANSI (Windows-1252); un carácter no representable se rechaza', () => {
    expect(encodeAnsi('Año ñandú').toString('latin1')).toBe('Año ñandú');
    expect(() => encodeAnsi('€uro✓')).toThrow(/ANSI/);
  });
  it('nombre rutempleador_aaaamm', () => expect(lreFileName('76.123.456-0', 2026, 11, 'csv', cat)).toMatch(/^76123456\d?_202611\.csv$|^761234560_202611\.csv$/));
});

describe('mapeo GPR → LRE', () => {
  it('la propuesta inicial es consistente con el catálogo', () => expect(mappingIssues(DEFAULT_MAPPING, cat)).toEqual([]));
  it('rechaza códigos inexistentes, de identificación o totales', () => {
    expect(mappingIssues([{ concept: 'X', treatment: 'CODIGO', lreCode: 9999, basis: 'prueba ficticia' }], cat)[0]).toMatch(/no existe/);
    expect(mappingIssues([{ concept: 'X', treatment: 'CODIGO', lreCode: 1101, basis: 'prueba ficticia' }], cat)[0]).toMatch(/IDENTIFICACION/);
    expect(mappingIssues([{ concept: 'X', treatment: 'CODIGO', lreCode: 5201, basis: 'prueba ficticia' }], cat)[0]).toMatch(/TOTALES|total/);
  });
  it('Ley 21.735 queda pendiente: no se inventa un código', () => expect(mappingFor(DEFAULT_MAPPING, 'APORTE_21735_CCI')?.treatment).toBe('PENDIENTE'));
  it('pensión de alimentos → 3186; cuotas sindicales por organización', () => { expect(mappingFor(DEFAULT_MAPPING, 'RJ_PENSION_ALIMENTOS')?.lreCode).toBe(3186); expect(mappingFor(DEFAULT_MAPPING, 'SIN_2200')?.treatment).toBe('CUOTA_SINDICAL'); });
});

describe('protección de datos y documento', () => {
  it('accesos al libro quedan registrados con su tipo', () => {
    expect(classifyAccess('/api/payroll-books/remuneraciones', 'GET')).toEqual({ category: 'REMUNERACIONES', kind: 'CONSULTA' });
    expect(classifyAccess('/api/payroll-books/remuneraciones/pdf', 'POST')).toEqual({ category: 'REMUNERACIONES', kind: 'DESCARGA' });
    expect(classifyAccess('/api/payroll-books/lre/export', 'POST')).toEqual({ category: 'REMUNERACIONES', kind: 'EXPORTACION' });
    expect(classifyAccess('/api/payroll-books/options', 'GET')).toBeNull();
  });
  it('el informe parcial se distingue del libro oficial', () => {
    const base = { meta: { legalEntity: { name: 'Empleador Ficticio', rut: '76123456-0' }, from: '2026-11', to: '2026-11', dataStatus: 'DEFINITIVA', catalog: { label: 'v8' }, mapping: { version: 1, status: 'VIGENTE' }, generatedAt: new Date().toISOString(), filters: {} }, columns: [{ code: 2101, name: 'Sueldo', group: 'HABERES', subgroup: 'IMPONIBLE_TRIBUTABLE' }], rows: [], total: { key: 'T', label: 'T', count: 0, values: {} }, subtotals: { area: [], establishment: [], costCenter: [] }, filterLabels: [], mode: 'RESUMEN' as const, issuedBy: 'x@prueba.test' };
    expect(renderBook({ ...base, meta: { ...base.meta, scope: 'PARCIAL' } })).toMatch(/INFORME PARCIAL/);
    const official = renderBook({ ...base, meta: { ...base.meta, scope: 'OFICIAL' } });
    expect(official).not.toMatch(/INFORME PARCIAL/);
    expect(official).toMatch(/Libro de Remuneraciones/);
    expect(official).toMatch(/size: A4 landscape/);
  });
});
