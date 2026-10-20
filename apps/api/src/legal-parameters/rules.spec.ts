import { getDefinition, LEGAL_PARAMETER_CATALOG, scopeKeyFor } from './catalog.js';
import { normalizeValidity, parseNumericValue, selectApproved, utcDay, validateTaxBrackets, dayKey, LegalParameterRuleError } from './rules.js';

const def = (code: string) => getDefinition(code)!;

// Tabla mensual en UTM publicada por el SII (octubre 2026: límites = UTM × 13,5 / 30 / 50 / 70 / 90 / 120 / 310).
const SII_TABLE = [
  { fromUtm: '0', toUtm: '13.5', factor: '0', deductionUtm: '0' },
  { fromUtm: '13.5', toUtm: '30', factor: '0.04', deductionUtm: '0.54' },
  { fromUtm: '30', toUtm: '50', factor: '0.08', deductionUtm: '1.74' },
  { fromUtm: '50', toUtm: '70', factor: '0.135', deductionUtm: '4.49' },
  { fromUtm: '70', toUtm: '90', factor: '0.23', deductionUtm: '11.14' },
  { fromUtm: '90', toUtm: '120', factor: '0.304', deductionUtm: '17.8' },
  { fromUtm: '120', toUtm: '310', factor: '0.35', deductionUtm: '23.32' },
  { fromUtm: '310', toUtm: null, factor: '0.4', deductionUtm: '38.82' },
];

describe('catálogo de parámetros legales', () => {
  it('códigos únicos y ámbito por AFP para las comisiones', () => {
    const codes = LEGAL_PARAMETER_CATALOG.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(scopeKeyFor(def('AFP_COMISION_PCT'), 'afp1')).toBe('AFP:afp1');
    expect(scopeKeyFor(def('UF'), 'x')).toBe('GLOBAL');
    expect(getDefinition('NO_EXISTE')).toBeUndefined();
  });
});

describe('vigencias según periodicidad', () => {
  it('diaria: un solo día', () => {
    expect(dayKey(normalizeValidity(def('UF'), utcDay('2026-10-01'), null).to!)).toBe('2026-10-01');
    expect(() => normalizeValidity(def('UF'), utcDay('2026-10-01'), utcDay('2026-10-02'))).toThrow(LegalParameterRuleError);
  });
  it('mensual: mes calendario completo', () => {
    expect(dayKey(normalizeValidity(def('UTM'), utcDay('2026-02-01'), null).to!)).toBe('2026-02-28');
    expect(() => normalizeValidity(def('UTM'), utcDay('2026-10-05'), null)).toThrow(/día 1/);
    expect(() => normalizeValidity(def('UTM'), utcDay('2026-10-01'), utcDay('2026-11-30'))).toThrow(/último día/);
  });
  it('rango: término opcional, no anterior al inicio', () => {
    expect(normalizeValidity(def('IMM_GENERAL'), utcDay('2026-05-01'), null).to).toBeNull();
    expect(() => normalizeValidity(def('IMM_GENERAL'), utcDay('2026-05-01'), utcDay('2026-04-30'))).toThrow(LegalParameterRuleError);
  });
});

describe('valores decimales', () => {
  it('conserva el valor exacto sin aritmética de punto flotante', () => {
    const v = parseNumericValue(def('UF'), '41065.38');
    expect(v.toString()).toBe('41065.38');
    expect(v.times('90').toFixed(2)).toBe('3695884.20');
    expect(parseNumericValue(def('SALUD_COTIZACION_PCT'), '7').plus('0.1').plus('0.2').toString()).toBe('7.3');
  });
  it('rechaza formato, decimales excedidos, cero y valores fuera de rango', () => {
    expect(() => parseNumericValue(def('UF'), '41.065,38')).toThrow(/número decimal/);
    expect(() => parseNumericValue(def('UTM'), '72151.5')).toThrow(/0 decimales/);
    expect(() => parseNumericValue(def('UF'), '0')).toThrow(/cero/);
    expect(() => parseNumericValue(def('SALUD_COTIZACION_PCT'), '170')).toThrow(/máximo/);
    expect(() => parseNumericValue(def('IUSC_TABLA_MENSUAL'), '1')).toThrow(/tabla/);
  });
});

describe('tabla del Impuesto Único', () => {
  it('acepta la estructura oficial del SII y reproduce sus montos en pesos', () => {
    const rows = validateTaxBrackets(SII_TABLE);
    const utm = '72151';
    expect(rows[1].fromUtm.times(utm).toFixed(2)).toBe('974038.50');
    expect(rows[7].fromUtm.times(utm).toFixed(2)).toBe('22366810.00');
    expect(rows[1].deductionUtm.times(utm).toFixed(2)).toBe('38961.54');
    expect(rows[7].deductionUtm.times(utm).toFixed(2)).toBe('2800901.82');
  });
  it('detecta tramos no contiguos, tope en el último tramo y rebajas sin continuidad', () => {
    expect(() => validateTaxBrackets(SII_TABLE.map((r, i) => (i === 2 ? { ...r, fromUtm: '31' } : r)))).toThrow(/debe comenzar donde termina/);
    expect(() => validateTaxBrackets(SII_TABLE.map((r, i) => (i === 7 ? { ...r, toUtm: '400' } : r)))).toThrow(/último tramo/);
    expect(() => validateTaxBrackets(SII_TABLE.map((r, i) => (i === 3 ? { ...r, deductionUtm: '4.94' } : r)))).toThrow(/continuidad/);
  });
});

describe('selección de la versión vigente', () => {
  const v = (id: string, status: 'DRAFT' | 'APPROVED' | 'ANNULLED', from: string, to: string | null, isExample = false) => ({
    id, status, isExample, effectiveFrom: utcDay(from), effectiveTo: to ? utcDay(to) : null,
  });
  const on = utcDay('2026-10-15');
  it('usa solo la versión aprobada vigente', () => {
    expect(selectApproved([v('a', 'APPROVED', '2026-05-01', null), v('b', 'DRAFT', '2026-10-01', null)], on)).toEqual({ version: expect.objectContaining({ id: 'a' }) });
  });
  it('rechaza ejemplos, borradores, vencidos e inexistentes con su motivo', () => {
    expect(selectApproved([v('e', 'DRAFT', '2026-10-01', '2026-10-31', true)], on)).toEqual({ failure: 'EXAMPLE_ONLY' });
    expect(selectApproved([v('d', 'DRAFT', '2026-10-01', null)], on)).toEqual({ failure: 'NOT_APPROVED' });
    expect(selectApproved([v('x', 'APPROVED', '2026-01-01', '2026-09-30')], on)).toEqual({ failure: 'EXPIRED' });
    // En diarios y mensuales un día/mes anterior aprobado no significa 'vencido', sino 'no registrado'.
    expect(selectApproved([v('u', 'APPROVED', '2026-10-31', '2026-10-31')], utcDay('2026-11-01'), 'DAILY')).toEqual({ failure: 'NOT_FOUND' });
    expect(selectApproved([v('m', 'APPROVED', '2026-11-01', '2026-11-30')], utcDay('2026-12-10'), 'MONTHLY')).toEqual({ failure: 'NOT_FOUND' });
    expect(selectApproved([v('n', 'ANNULLED', '2026-10-01', null)], on)).toEqual({ failure: 'NOT_FOUND' });
    expect(selectApproved([], on)).toEqual({ failure: 'NOT_FOUND' });
  });
});

import { EMPLOYER_PENSION_STRUCTURE, employerPensionStructureOn } from './catalog.js';
import { structureMismatches } from './rules.js';
import { Prisma } from '../generated/prisma/client.js';

describe('cotización de cargo del empleador — sin duplicidad del SIS', () => {
  it('la estructura usa cada código una vez, incluye el SIS como componente y excluye total y obsoletos', () => {
    for (const s of EMPLOYER_PENSION_STRUCTURE) {
      expect(new Set(s.components).size).toBe(s.components.length);
      expect(s.components.filter((c) => c === 'SIS_TASA_PCT')).toHaveLength(1);
      expect(s.components).not.toContain(s.total);
      for (const c of s.components) expect(getDefinition(c)?.role ?? 'RATE').toBe('RATE');
      expect(getDefinition(s.total)?.role).toBe('CONTROL_TOTAL');
    }
    expect(s4()).not.toContain('APORTE_EMPLEADOR_21735_SIS_CEV_PCT');
    expect(getDefinition('APORTE_EMPLEADOR_21735_SIS_CEV_PCT')?.role).toBe('DEPRECATED');
    function s4() { return EMPLOYER_PENSION_STRUCTURE.flatMap((s) => s.components); }
  });
  it('la estructura no está modelada antes de agosto 2026', () => {
    expect(employerPensionStructureOn('2026-07-31')).toBeNull();
    expect(employerPensionStructureOn('2026-10-15')?.components).toContain('SIS_TASA_PCT');
  });
  const p = (from: string, to: string | null, v: string) => ({ effectiveFrom: utcDay(from), effectiveTo: to ? utcDay(to) : null, value: new Prisma.Decimal(v) });
  const total = p('2026-08-01', '2027-07-31', '3.5');
  it('octubre 2026: 0,1 + 1,78 + 0,72 + 0,90 = 3,5 (SIS dentro del total)', () => {
    expect(structureMismatches(total, {
      cci: [p('2026-08-01', '2027-07-31', '0.1')], sis: [p('2026-08-01', '2026-10-31', '1.78')],
      cev: [p('2026-08-01', '2026-10-31', '0.72')], crp: [p('2026-08-01', '2027-07-31', '0.9')],
    })).toEqual([]);
  });
  it('detecta un SIS sumado aparte o un componente que no cuadra', () => {
    expect(structureMismatches(total, {
      cci: [p('2026-08-01', null, '0.1')], sis: [p('2026-08-01', null, '1.78')], cev: [p('2026-08-01', null, '2.5')], crp: [p('2026-08-01', null, '0.9')],
    })).toEqual([{ day: '2026-08-01', sum: '5.28', total: '3.5' }]);
  });
  it('evalúa cada cambio de componente y omite los días sin todos los componentes', () => {
    const r = structureMismatches(total, {
      cci: [p('2026-08-01', '2027-07-31', '0.1')], sis: [p('2026-08-01', '2026-10-31', '1.78'), p('2026-11-01', '2027-01-31', '1.80')],
      cev: [p('2026-08-01', '2026-10-31', '0.72')], crp: [p('2026-08-01', '2027-07-31', '0.9')],
    });
    expect(r).toEqual([]); // noviembre: falta la CEV → no evaluable, sin falso positivo
  });
});
