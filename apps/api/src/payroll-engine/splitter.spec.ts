/**
 * Splitter — reglas puras: construcción de segmentos, días computables (mes comercial de 30
 * días) en meses de 28, 29, 30 y 31 días, motivos, fusión de cortes sin efecto, distribución
 * contable exacta y determinismo.
 */
import { Prisma } from '../generated/prisma/client.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import type { OutLine } from '../payroll-run/calculation-types.js';
import { buildSegments, COMMERCIAL_30, costCenterSummary, costDistribution, distributeAmount, rangeParts, runsOf, type PayrollSegment } from './splitter.js';

const D = (v: string | number) => new Prisma.Decimal(v);
let n = 0;
const r = (kind: 'numeric' | 'ref', value: string, validFrom: string, validTo: string | null = null, recordId = `r${++n}`): DataReading =>
  ({ itemCode: '', value: { kind, value } as never, validFrom, validTo, recordId, recordedAt: new Date(0), origin: 'CONTRACT', sourceTable: null, sourceId: null, sourceEventId: null });

function segs(opts: { from: string; to: string; periodStart?: string; timelines?: Record<string, DataReading[]>; events?: Array<DataReading & { itemCode: string }> }): PayrollSegment[] {
  return buildSegments({
    contractId: 'k', from: opts.from, to: opts.to, periodStart: opts.periodStart ?? `${opts.from.slice(0, 8)}01`, rule: COMMERCIAL_30,
    base: { 'CTR.SUELDO_BASE': r('numeric', '1000000', '2020-01-01', null, 'base') }, timelines: opts.timelines ?? {}, events: opts.events ?? [],
  });
}
const days = (s: PayrollSegment[]) => s.map((x) => [x.from, x.to, x.computableDays]);

describe('splitter: segmentos y días computables', () => {
  it('mes sin modificaciones: un segmento de 30 días en meses de 28, 29, 30 y 31 días', () => {
    for (const [from, to] of [['2027-02-01', '2027-02-28'], ['2028-02-01', '2028-02-29'], ['2026-11-01', '2026-11-30'], ['2026-10-01', '2026-10-31']]) {
      const s = segs({ from, to });
      expect(s).toHaveLength(1);
      expect(s[0].computableDays).toBe(30);
      expect(s[0].reasons[0].kind).toBe('INICIO_PERIODO');
    }
  });

  it('un cambio de sueldo el 16: 15 + 15 días (octubre, 31 días)', () => {
    const s = segs({ from: '2026-10-01', to: '2026-10-31', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15'), r('numeric', '1200000', '2026-10-16')] } });
    expect(days(s)).toEqual([['2026-10-01', '2026-10-15', 15], ['2026-10-16', '2026-10-31', 15]]);
    expect(s[1].reasons).toEqual([expect.objectContaining({ kind: 'CAMBIO', itemCode: 'CTR.SUELDO_BASE', effects: ['MONTO'] })]);
    expect(s[1].values['CTR.SUELDO_BASE'].value.value).toBe('1200000');
  });

  it('múltiples cambios: 10 + 10 + 10 días', () => {
    const s = segs({ from: '2026-10-01', to: '2026-10-31', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1', '2026-01-01', '2026-10-10'), r('numeric', '2', '2026-10-11', '2026-10-20'), r('numeric', '3', '2026-10-21')] } });
    expect(days(s)).toEqual([['2026-10-01', '2026-10-10', 10], ['2026-10-11', '2026-10-20', 10], ['2026-10-21', '2026-10-31', 10]]);
  });

  it('sin días duplicados ni perdidos: cambio el día 31, el 28 de febrero y el 29 de febrero bisiesto', () => {
    const oct = segs({ from: '2026-10-01', to: '2026-10-31', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1', '2026-01-01', '2026-10-30'), r('numeric', '2', '2026-10-31')] } });
    expect(days(oct)).toEqual([['2026-10-01', '2026-10-30', 30], ['2026-10-31', '2026-10-31', 0]]);
    expect(oct[1].calendarDays).toBe(1);
    const feb = segs({ from: '2027-02-01', to: '2027-02-28', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1', '2026-01-01', '2027-02-27'), r('numeric', '2', '2027-02-28')] } });
    expect(days(feb)).toEqual([['2027-02-01', '2027-02-27', 27], ['2027-02-28', '2027-02-28', 3]]);
    const leap = segs({ from: '2028-02-01', to: '2028-02-29', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1', '2026-01-01', '2028-02-28'), r('numeric', '2', '2028-02-29')] } });
    expect(days(leap)).toEqual([['2028-02-01', '2028-02-28', 28], ['2028-02-29', '2028-02-29', 2]]);
    for (const s of [oct, feb, leap]) expect(s.reduce((t, x) => t + x.computableDays, 0)).toBe(30);
  });

  it('cambio simultáneo de sueldo y centro de costo: un solo corte con dos motivos', () => {
    const s = segs({
      from: '2026-10-01', to: '2026-10-31', timelines: {
        'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15'), r('numeric', '1200000', '2026-10-16')],
        'CTR.CENTRO_COSTO': [r('ref', 'cc-adm', '2026-01-01', '2026-10-15'), r('ref', 'cc-edu', '2026-10-16')],
      },
    });
    expect(s).toHaveLength(2);
    expect(s[1].reasons.map((x) => x.itemCode)).toEqual(['CTR.SUELDO_BASE', 'CTR.CENTRO_COSTO']);
  });

  it('un tramo nuevo con el mismo valor no genera segmento', () => {
    const s = segs({ from: '2026-10-01', to: '2026-10-31', timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15'), r('numeric', '1000000', '2026-10-16')] } });
    expect(days(s)).toEqual([['2026-10-01', '2026-10-31', 30]]);
  });

  it('ingreso y término dentro del período: la ventana del contrato conserva el criterio de CT-01', () => {
    expect(days(segs({ from: '2026-10-16', to: '2026-10-31', periodStart: '2026-10-01' }))).toEqual([['2026-10-16', '2026-10-31', 15]]);
    expect(segs({ from: '2026-10-16', to: '2026-10-31', periodStart: '2026-10-01' })[0].reasons[0].kind).toBe('INGRESO');
    expect(days(segs({ from: '2026-10-01', to: '2026-10-20' }))).toEqual([['2026-10-01', '2026-10-20', 20]]);
    expect(days(segs({ from: '2027-02-15', to: '2027-02-28', periodStart: '2027-02-01' }))).toEqual([['2027-02-15', '2027-02-28', 16]]);
  });

  it('una licencia corta el período en su inicio y en el día siguiente a su término', () => {
    const lic = { ...r('numeric', '11', '2026-10-10', '2026-10-20', 'lic'), itemCode: 'LIC.MEDICA' };
    const s = segs({ from: '2026-10-01', to: '2026-10-31', events: [lic] });
    expect(days(s)).toEqual([['2026-10-01', '2026-10-09', 9], ['2026-10-10', '2026-10-20', 11], ['2026-10-21', '2026-10-31', 10]]);
    expect(s[1].events.map((e) => e.recordId)).toEqual(['lic']);
    expect(s[1].reasons[0].kind).toBe('INICIO_EVENTO');
    expect(s[2].reasons[0].kind).toBe('FIN_EVENTO');
  });

  it('tramos de sueldo y partes de un rango: licencia que atraviesa un cambio de sueldo', () => {
    const lic = { ...r('numeric', '11', '2026-10-10', '2026-10-20', 'lic'), itemCode: 'LIC.MEDICA' };
    const s = segs({ from: '2026-10-01', to: '2026-10-31', events: [lic], timelines: { 'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15', 'a'), r('numeric', '1200000', '2026-10-16', null, 'b')] } });
    expect(runsOf(s, 'CTR.SUELDO_BASE').map((x) => [x.reading?.recordId, x.days])).toEqual([['a', 15], ['b', 15]]);
    expect(rangeParts(s, '2026-10-10', '2026-10-20').map((p) => [p.from, p.to, p.days])).toEqual([['2026-10-10', '2026-10-15', 6], ['2026-10-16', '2026-10-20', 5]]);
  });

  it('ejecución repetida: segmentos idénticos', () => {
    const t = { 'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15', 'a'), r('numeric', '1200000', '2026-10-16', null, 'b')] };
    expect(JSON.stringify(segs({ from: '2026-10-01', to: '2026-10-31', timelines: t }))).toBe(JSON.stringify(segs({ from: '2026-10-01', to: '2026-10-31', timelines: t })));
  });
});

describe('splitter: distribución contable', () => {
  it('reparto exacto al centavo (mayor resto)', () => {
    expect(distributeAmount(D(100), [D(1), D(1), D(1)]).map((x) => x.toFixed(2))).toEqual(['33.34', '33.33', '33.33']);
    expect(distributeAmount(D(-400000), [D(6000000), D(6000000)]).map((x) => x.toFixed(2))).toEqual(['-200000.00', '-200000.00']);
    expect(distributeAmount(D(0), [D(0), D(0)]).map((x) => x.toFixed(2))).toEqual(['0.00', '0.00']);
  });

  it('cada línea se distribuye completa; las cotizaciones siguen al imponible de cada segmento', () => {
    const s = segs({
      from: '2026-10-01', to: '2026-10-31', timelines: {
        'CTR.SUELDO_BASE': [r('numeric', '1000000', '2026-01-01', '2026-10-15', 'a'), r('numeric', '1200000', '2026-10-16', null, 'b')],
        'CTR.CENTRO_COSTO': [r('ref', 'cc-adm', '2026-01-01', '2026-10-15'), r('ref', 'cc-edu', '2026-10-16')],
      },
    });
    const lines: OutLine[] = [
      { conceptCode: 'SUELDO_BASE', amount: D(500000), contractId: 'k', origin: 'CONTRACT', pensionable: true, segmentShares: [{ segmentId: s[0].id, weight: D(15) }] },
      { conceptCode: 'SUELDO_BASE', amount: D(600000), contractId: 'k', origin: 'CONTRACT', pensionable: true, segmentShares: [{ segmentId: s[1].id, weight: D(15) }] },
      { conceptCode: 'AFP', amount: D(110001), contractId: null, origin: 'SYSTEM_CALCULATION' },
      { conceptCode: 'SIS_EMPLEADOR', amount: D(19580), contractId: null, origin: 'SYSTEM_CALCULATION', employerCost: true },
      { conceptCode: 'BONO', amount: D(1000), contractId: 'k', origin: 'SYSTEM_CALCULATION' },
    ];
    const a = costDistribution(lines, s, new Set(['SUELDO_BASE', 'BONO']));
    for (const l of lines) {
      const sum = a.filter((x) => x.conceptCode === l.conceptCode).reduce((t, x) => t.plus(x.amount), D(0));
      expect(sum.toFixed(2)).toBe(a.some((x) => x.conceptCode === l.conceptCode && x.basis === 'SEGMENTO') ? '1100000.00' : l.amount.toFixed(2));
    }
    const afp = a.filter((x) => x.conceptCode === 'AFP');
    expect(afp.map((x) => [x.costCenterId, x.amount, x.basis])).toEqual([['cc-adm', '50000.45', 'IMPONIBLE'], ['cc-edu', '60000.55', 'IMPONIBLE']]);
    expect(a.filter((x) => x.conceptCode === 'BONO').map((x) => x.amount)).toEqual(['500.00', '500.00']);
    const summary = costCenterSummary(a);
    expect(summary.find((x) => x.costCenterId === 'cc-adm')?.haberes).toBe('500500.00');
    expect(summary.find((x) => x.costCenterId === 'cc-edu')?.aportesEmpleador).toBe('10680.00');
  });
});
