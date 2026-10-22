import { describe, expect, it } from 'vitest';
import { bienniumSegments, completions, daysUpTo, mergePeriods, spanDays, summary, type ServicePeriod } from './biennium-consolidation.js';

const P = (from: string, to: string | null, source: ServicePeriod['source'] = 'ANTECEDENTE'): ServicePeriod => ({ from, to, source, ref: `${from}`, label: from });
const policy = { maxBienniums: 15, daysPerBiennium: 730 };

describe('consolidación de experiencia y bienios', () => {
  it('une períodos superpuestos y contiguos sin duplicar días', () => {
    const m = mergePeriods([P('2020-01-01', '2020-12-31'), P('2020-06-01', '2021-06-30'), P('2021-07-01', '2021-12-31'), P('2023-01-01', '2023-12-31')]);
    expect(m).toEqual([{ from: '2020-01-01', to: '2021-12-31' }, { from: '2023-01-01', to: '2023-12-31' }]);
    expect(daysUpTo(m, '2030-01-01')).toBe(731 + 365);
  });

  it('bienios completos y fechas de cumplimiento a través de varios empleadores', () => {
    const periods = [P('2018-01-01', '2019-06-30'), P('2019-01-01', '2020-12-31'), P('2022-03-01', null, 'CONTRATO')];
    const s = summary(periods, policy, '2026-10-31');
    expect(s.consolidatedDays).toBe(1096 + daysUpTo([{ from: '2022-03-01', to: null }], '2026-10-31'));
    expect(s.overlappingDays).toBe(181);
    expect(s.completions[0]).toEqual({ biennium: 1, date: '2019-12-31', days: 730 });
    expect(s.bienniums).toBe(Math.floor(s.consolidatedDays / 730));
    expect(s.next!.date > '2026-10-31').toBe(true);
  });

  it('el siguiente bienio rige en su fecha (proyección del contrato vigente) y respeta el máximo', () => {
    const segs = bienniumSegments([P('2026-01-01', null, 'CONTRATO')], { maxBienniums: 3, daysPerBiennium: 730 });
    expect(segs.map((s) => [s.biennium, s.from, s.to])).toEqual([[0, '2026-01-01', '2027-12-30'], [1, '2027-12-31', '2029-12-29'], [2, '2029-12-30', '2031-12-29'], [3, '2031-12-30', null]]);
    expect(completions(mergePeriods([P('2000-01-01', null)]), policy)).toHaveLength(15);
  });

  it('un período cerrado deja el último bienio vigente (no se pierde)', () => {
    const segs = bienniumSegments([P('2015-01-01', '2019-12-31')], policy);
    expect(segs.map((s) => [s.biennium, s.to])).toEqual([[0, '2016-12-29'], [1, '2018-12-29'], [2, null]]);
  });

  it('BIE-005: períodos consecutivos y con laguna son válidos; la laguna no se cuenta', () => {
    const cons = summary([P('2020-01-01', '2020-12-31'), P('2021-01-01', '2021-12-31')], policy, '2030-01-01');
    expect(cons.consolidatedDays).toBe(731);
    expect(cons.overlaps).toEqual([]);
    expect(cons.gaps).toEqual([]);
    const gap = summary([P('2020-01-01', '2020-12-31'), P('2021-03-01', '2021-12-31')], policy, '2030-01-01');
    expect(gap.consolidatedDays).toBe(366 + 306);
    expect(gap.gaps).toEqual([{ from: '2021-01-01', to: '2021-02-28', days: 59 }]);
    expect(gap.overlaps).toEqual([]);
  });

  it('BIE-005: traslapos exactos por par de registros (también contrato con antecedente) y una sola cuenta', () => {
    const periods = [{ ...P('2020-01-01', '2020-12-31'), ref: 'A' }, { ...P('2020-10-01', '2021-03-31'), ref: 'B' }, { ...P('2021-03-01', null, 'CONTRATO'), ref: 'K' }];
    const s = summary(periods, policy, '2021-12-31');
    expect(s.overlaps.map((o) => [o.a.ref, o.b.ref, o.from, o.to, o.days])).toEqual([['A', 'B', '2020-10-01', '2020-12-31', 92], ['B', 'K', '2021-03-01', '2021-03-31', 31]]);
    expect(s.overlappingDays).toBe(92 + 31);
    expect(s.consolidatedDays).toBe(spanDays('2020-01-01', '2021-12-31'));
  });

  it('BIE-005: un período incoherente se informa y no se cuenta', () => {
    const s = summary([P('2020-01-01', '2020-12-31'), { ...P('2022-05-01', '2022-01-01'), ref: 'X' }], policy, '2030-01-01');
    expect(s.invalid.map((p) => p.ref)).toEqual(['X']);
    expect(s.consolidatedDays).toBe(366);
  });

  it('sin períodos no hay tramos', () => {
    expect(bienniumSegments([], policy)).toEqual([]);
  });
});
