import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { consolidate, employeeTotals, factorErrors, hasErrors, validateEmployee } from './tax-rules.js';

const f = new Map([[1, new Prisma.Decimal('1.10')], [2, new Prisma.Decimal('1.05')]]);
describe('consolidación tributaria', () => {
  it('suma regular y corrección en el mes de devengo y actualiza', () => {
    const m = consolidate([{ employeeId: 'a', month: 1, tributable: 1000, impuesto: 100, noGravado: 50 }, { employeeId: 'a', month: 1, tributable: -200, impuesto: -20, noGravado: 0 }, { employeeId: 'a', month: 2, tributable: 500, impuesto: 0, noGravado: 0 }], f).get('a')!;
    expect(m[0]).toMatchObject({ month: 1, tributable: '800', impuesto: '80', noGravado: '50', tributableActualizado: '880', impuestoActualizado: '88' });
    expect(employeeTotals(m)).toMatchObject({ tributable: '1300', tributableActualizado: '1405', meses: 2 });
  });
  it('sin factor no inventa actualización', () => expect(consolidate([{ employeeId: 'a', month: 3, tributable: 1, impuesto: 0, noGravado: 0 }], f).get('a')![0].tributableActualizado).toBeNull());
  it('valida RUT y negativos', () => {
    const m = consolidate([{ employeeId: 'a', month: 1, tributable: -1, impuesto: 0, noGravado: 0 }], f).get('a')!;
    const v = validateEmployee({ rut: '1-1', name: 'X' }, m);
    expect(v.map((x) => x.code)).toEqual(['RUT', 'NEGATIVO']); expect(hasErrors(v)).toBe(true);
  });
  it('exige los doce factores', () => {
    expect(factorErrors([1, 2])[0].message).toMatch(/3, 4/);
    expect(factorErrors(Array.from({ length: 12 }, (_x, i) => i + 1))).toEqual([]);
  });
});
