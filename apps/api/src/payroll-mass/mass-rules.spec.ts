import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { ledger, massAmount, parseImport, treatmentErrors } from './mass-rules.js';

const D = (v: number) => new Prisma.Decimal(v);
describe('correcciones masivas', () => {
  it('calcula fijo, porcentaje y diferenciado', () => {
    expect(massAmount('FIJO', D(5000), null, null).amount?.toString()).toBe('5000');
    expect(massAmount('PORCENTAJE', D(2.5), D(1000000), null).amount?.toString()).toBe('25000');
    expect(massAmount('DIFERENCIADO', null, null, D(7000)).amount?.toString()).toBe('7000');
  });
  it('excluye con motivo lo no calculable', () => {
    expect(massAmount('PORCENTAJE', D(5), null, null).reason).toMatch(/base/);
    expect(massAmount('DIFERENCIADO', null, null, null).reason).toMatch(/monto/);
    expect(massAmount('FIJO', D(0), null, null).reason).toMatch(/inválido/);
  });
  it('prevalida la planilla fila a fila', () => {
    const r = parseImport([['RUT', 'MONTO'], ['11.111.111-1', 1000], ['11111111-1', 2000], ['1-1', 3000], ['22222222-2', 'x'], [null, null]]);
    expect(r.rows.map((x) => x.error)).toEqual([null, 'RUT repetido en la planilla', 'RUT inválido', 'Monto inválido']);
    expect(r.rows[0]).toMatchObject({ row: 2, amount: '1000' });
  });
  it('exige las columnas', () => expect(parseImport([['A', 'B']]).error).toMatch(/RUT y MONTO/));
});
describe('pagos extraordinarios', () => {
  it('mantiene separados los montos', () => {
    expect(ledger({ accrued: D(100000), advanced: D(60000), inProcess: D(10000), finalNet: D(500000) })).toEqual({ devengado: '100000', anticipado: '60000', enProceso: '10000', liquidoDefinitivo: '500000', saldoPendiente: '30000' });
  });
  it('no usa un concepto sin tratamiento validado', () => {
    expect(treatmentErrors({ name: 'Bono', type: 'EARNING', isActive: true, treatmentValidatedAt: null }, 'EARNING', 'Haber')[0]).toMatch(/no tiene validado/);
    expect(treatmentErrors({ name: 'Bono', type: 'EARNING', isActive: true, treatmentValidatedAt: new Date() }, 'DEDUCTION', 'Anticipo')[0]).toMatch(/descuento/);
    expect(treatmentErrors(null, 'EARNING', 'Haber')[0]).toMatch(/no encontrado/);
  });
});
