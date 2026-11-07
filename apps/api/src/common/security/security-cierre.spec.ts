import { describe, expect, it } from 'vitest';
import { APPROVAL_PERMISSIONS, hasEffectivePermission } from './approval-permissions.js';
import { violations } from '../../security/role-incompatibility.service.js';

describe('SEG-CIERRE: el ADMIN legado no omite aprobaciones', () => {
  const admin = { role: 'ADMIN', permissions: [] as string[] };
  it('conserva lo administrativo', () => {
    expect(hasEffectivePermission(admin, 'security.manage')).toBe(true);
    expect(hasEffectivePermission(admin, 'payroll.manage')).toBe(true);
  });
  it('no tiene aprobaciones ni controles económicos implícitos', () => {
    for (const p of APPROVAL_PERMISSIONS) expect(hasEffectivePermission(admin, p)).toBe(false);
  });
  it('con asignación explícita sí', () => {
    expect(hasEffectivePermission({ role: 'ADMIN', permissions: ['payroll.correction.approve'] }, 'payroll.correction.approve')).toBe(true);
  });
});

describe('SEG-CIERRE: matriz de roles incompatibles', () => {
  const rules = [{ id: '1', roleA: 'PAYROLL_OPERATOR', roleB: 'PAYROLL_CORRECTION_APPROVER', reason: 'x' }];
  it('detecta el par en la unión de roles de la persona', () => {
    expect(violations(['PAYROLL_OPERATOR', 'PAYROLL_CORRECTION_APPROVER'], rules)).toHaveLength(1);
  });
  it('el par es simétrico y no marca roles compatibles', () => {
    expect(violations(['PAYROLL_CORRECTION_APPROVER', 'PAYROLL_OPERATOR'], rules)).toHaveLength(1);
    expect(violations(['PAYROLL_OPERATOR', 'HR_OPERATOR'], rules)).toHaveLength(0);
  });
});
