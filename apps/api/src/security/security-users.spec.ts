import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PermissionsGuard } from '../common/guards/permissions.guard.js';
import { SecurityController } from './security.controller.js';
import { CreateUserDto, UpdateUserDto, UserStatusDto } from './dto.js';
import { passwordPolicyViolations } from './password-policy.js';

type User = { role: string; permissions: string[] };
function canActivate(handler: string, user: User): boolean {
  const context = {
    getHandler: () => (SecurityController.prototype as unknown as Record<string, unknown>)[handler],
    getClass: () => SecurityController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  return new PermissionsGuard(new Reflector()).canActivate(context);
}

const viewer: User = { role: 'EMPLOYEE', permissions: ['security.view'] };
const manager: User = { role: 'EMPLOYEE', permissions: ['security.view', 'security.manage'] };
const rrhhLegacy: User = { role: 'RRHH', permissions: [] };
const approver: User = { role: 'EMPLOYEE', permissions: ['documents.view', 'signature.view', 'signature.approve'] };

describe('SEG-USR — administración de usuarios', () => {
  it('crear, modificar, activar/desactivar y asignar roles exige security.manage (ni RRHH legado ni security.view bastan)', () => {
    for (const h of ['createUser', 'updateUser', 'setStatus', 'setRoles', 'setRolePermissions']) {
      expect(canActivate(h, manager)).toBe(true);
      expect(canActivate(h, viewer)).toBe(false);
      expect(canActivate(h, rrhhLegacy)).toBe(false);
      expect(canActivate(h, approver)).toBe(false);
    }
  });

  it('consultas (usuarios, empresas, historial) exigen security.view', () => {
    for (const h of ['users', 'legalEntities', 'userAudit', 'roles']) {
      expect(canActivate(h, viewer)).toBe(true);
      expect(canActivate(h, approver)).toBe(false);
    }
  });

  it('política de contraseña inicial segura', () => {
    expect(passwordPolicyViolations('Fx7#kq2LmP9w', 'ana.perez@empresa.cl')).toEqual([]);
    expect(passwordPolicyViolations('Corta1!', 'a@b.cl').join()).toMatch(/12 caracteres/);
    expect(passwordPolicyViolations('sinmayusculas1!x', 'a@b.cl').join()).toMatch(/mayúscula/);
    expect(passwordPolicyViolations('SINMINUSCULAS1!X', 'a@b.cl').join()).toMatch(/minúscula/);
    expect(passwordPolicyViolations('SinNumerosXyz!', 'a@b.cl').join()).toMatch(/número/);
    expect(passwordPolicyViolations('SinSimbolos123X', 'a@b.cl').join()).toMatch(/símbolo/);
    expect(passwordPolicyViolations('AnaPerez#2026x', 'anaperez@empresa.cl').join()).toMatch(/identificador/);
    expect(passwordPolicyViolations('MiPassword#2026', 'x@y.cl').join()).toMatch(/uso común/);
    expect(passwordPolicyViolations('Bxxxx#1cdefghij', 'x@y.cl').join()).toMatch(/repetir/);
    expect(passwordPolicyViolations('Ñ'.repeat(40) + 'a1#', 'x@y.cl').join()).toMatch(/72 bytes/);
  });

  it('DTO: identificador normalizado, clasificación válida, empresas obligatorias; el correo no se modifica', () => {
    const ok = plainToInstance(CreateUserDto, { fullName: ' Ana Pérez ', email: ' Ana.Perez@Empresa.CL ', password: 'x', userType: 'OPERADOR', legalEntityIds: ['le'] });
    expect(validateSync(ok)).toEqual([]);
    expect(ok.email).toBe('ana.perez@empresa.cl');
    expect(ok.fullName).toBe('Ana Pérez');
    const bad = plainToInstance(CreateUserDto, { fullName: 'Ana', email: 'no-correo', password: 'x', userType: 'ADMIN' });
    expect(validateSync(bad).map((e) => e.property).sort()).toEqual(['email', 'legalEntityIds', 'userType']);
    expect(validateSync(plainToInstance(UpdateUserDto, { email: 'otro@x.cl' })).map((e) => e.property)).toEqual(['email']);
    expect(validateSync(plainToInstance(UserStatusDto, { isActive: false, reason: 'x' })).map((e) => e.property)).toEqual(['reason']);
  });
});
