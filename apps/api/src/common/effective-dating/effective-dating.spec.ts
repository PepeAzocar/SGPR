import { BadRequestException, ConflictException } from '@nestjs/common';
import { isEffectiveOn, planEffectiveChange, toDay } from './effective-dating.js';

const d = (s: string) => toDay(s);

describe('effective-dating', () => {
  it('cierra el registro abierto el día anterior al nuevo (cambio normal, sin borrar historia)', () => {
    const plan = planEffectiveChange(
      [{ id: 'A', effectiveFrom: d('2025-01-01'), effectiveTo: null }],
      { effectiveFrom: d('2026-09-01'), effectiveTo: null },
      { allowCloseOpen: true, label: 'domicilio' },
    );
    expect(plan.close).toEqual({ id: 'A', effectiveTo: d('2026-08-31') });
  });

  it('rechaza fecha hasta anterior a fecha desde', () => {
    expect(() =>
      planEffectiveChange([], { effectiveFrom: d('2026-01-10'), effectiveTo: d('2026-01-09') }, { allowCloseOpen: true, label: 'x' }),
    ).toThrow(BadRequestException);
  });

  it('rechaza solapamientos que no son un cambio normal', () => {
    const siblings = [{ id: 'A', effectiveFrom: d('2025-01-01'), effectiveTo: d('2025-12-31') }];
    expect(() =>
      planEffectiveChange(siblings, { effectiveFrom: d('2025-06-01'), effectiveTo: null }, { allowCloseOpen: true, label: 'x' }),
    ).toThrow(ConflictException);
    // Un registro abierto que comienza el mismo día no se puede cerrar el día anterior.
    expect(() =>
      planEffectiveChange(
        [{ id: 'B', effectiveFrom: d('2026-01-01'), effectiveTo: null }],
        { effectiveFrom: d('2026-01-01'), effectiveTo: null },
        { allowCloseOpen: true, label: 'x' },
      ),
    ).toThrow(ConflictException);
    // En correcciones no se cierra automáticamente nada.
    expect(() =>
      planEffectiveChange(
        [{ id: 'A', effectiveFrom: d('2025-01-01'), effectiveTo: null }, { id: 'B', effectiveFrom: d('2026-01-01'), effectiveTo: null }],
        { id: 'B', effectiveFrom: d('2026-01-01'), effectiveTo: null },
        { allowCloseOpen: false, label: 'x' },
      ),
    ).toThrow(ConflictException);
  });

  it('determina el registro vigente en una fecha', () => {
    const a = { effectiveFrom: d('2025-01-01'), effectiveTo: d('2026-08-31') };
    const b = { effectiveFrom: d('2026-09-01'), effectiveTo: null };
    expect(isEffectiveOn(a, d('2026-08-31'))).toBe(true);
    expect(isEffectiveOn(b, d('2026-08-31'))).toBe(false);
    expect(isEffectiveOn(b, d('2030-01-01'))).toBe(true);
  });
});
