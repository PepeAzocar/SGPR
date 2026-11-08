import { describe, expect, it } from 'vitest';
import { changedFields, classifyAction } from './catalog-audit.interceptor.js';
import { termsErrors } from '../../employee-pension-savings/employee-pension-savings.service.js';

const row = (o: Record<string, unknown>) => ({ id: 'x', ...o });

describe('bitácora de catálogos', () => {
  it('reporta solo los campos que cambiaron e ignora marcas de tiempo', () => {
    expect(changedFields(row({ name: 'A', updatedAt: 1 }), row({ name: 'B', updatedAt: 2 }))).toEqual({ name: { de: 'A', a: 'B' } });
  });
  it('clasifica desactivación y reactivación por isActive o status', () => {
    expect(classifyAction('PATCH', row({ isActive: true }), row({ isActive: false }))).toBe('DESACTIVACION');
    expect(classifyAction('PATCH', row({ status: 'INACTIVE' }), row({ status: 'ACTIVE' }))).toBe('REACTIVACION');
    expect(classifyAction('PATCH', row({ name: 'A' }), row({ name: 'B' }))).toBe('MODIFICACION');
    expect(classifyAction('POST', null, row({}))).toBe('CREACION');
    expect(classifyAction('DELETE', row({}), null)).toBe('ELIMINACION');
  });
});

describe('coherencia de productos de ahorro', () => {
  const base = { productType: 'APV', taxRegime: 'A', contributionMode: 'MONTO', amount: 1000, percentage: null };
  it('acepta un producto completo', () => expect(termsErrors(base)).toEqual([]));
  it('exige régimen en APV y cotización voluntaria (CT-07 lo bloquearía)', () => {
    expect(termsErrors({ ...base, taxRegime: null })).toHaveLength(1);
    expect(termsErrors({ ...base, productType: 'COTIZACION_VOLUNTARIA', taxRegime: null })).toHaveLength(1);
    expect(termsErrors({ ...base, productType: 'CAV', taxRegime: null })).toEqual([]);
  });
  it('exige monto o porcentaje positivo según la modalidad', () => {
    expect(termsErrors({ ...base, amount: 0 })).toHaveLength(1);
    expect(termsErrors({ ...base, contributionMode: 'PORCENTAJE', amount: null, percentage: 2.5 })).toEqual([]);
    expect(termsErrors({ ...base, contributionMode: 'PORCENTAJE', amount: null, percentage: null })).toHaveLength(1);
  });
});
