import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { PermissionsGuard } from '../common/guards/permissions.guard.js';
import { equivalentPermissions } from '../common/guards/roles.guard.js';
import { ContractAnnexesController, ContractAnnexTypesController } from './contract-annexes.controller.js';

type User = { role: string; permissions: string[] };

function canActivate(controller: Function, handler: string, user: User): boolean {
  const context = {
    getHandler: () => controller.prototype[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  return new PermissionsGuard(new Reflector()).canActivate(context);
}

const viewer: User = { role: 'EMPLOYEE', permissions: ['people.view'] };
const operator: User = { role: 'EMPLOYEE', permissions: ['people.view', 'people.manage'] };
const employee: User = { role: 'EMPLOYEE', permissions: [] };

describe('RBAC de Contratos y Anexos', () => {
  it('anexos: consulta con people.view; crear, corregir, anular y emitir con people.manage', () => {
    expect(canActivate(ContractAnnexesController, 'list', employee)).toBe(false);
    expect(canActivate(ContractAnnexesController, 'list', viewer)).toBe(true);
    for (const handler of ['create', 'update', 'annul', 'preview', 'generate']) {
      expect(canActivate(ContractAnnexesController, handler, viewer)).toBe(false);
      expect(canActivate(ContractAnnexesController, handler, operator)).toBe(true);
    }
  });

  it('tipos de anexo: modificables solo con utilities.manage', () => {
    expect(canActivate(ContractAnnexTypesController, 'list', viewer)).toBe(true);
    expect(canActivate(ContractAnnexTypesController, 'create', operator)).toBe(false);
  });

  it('contratos (roles legados → RBAC): historial con people.view, emisión de documento con people.manage', () => {
    expect(equivalentPermissions('contracts', 'GET', ['ADMIN', 'RRHH'])).toEqual([['people.view']]);
    expect(equivalentPermissions('contracts', 'POST', ['ADMIN', 'RRHH'])).toEqual([['people.manage']]);
    expect(equivalentPermissions('contracts', 'PATCH', ['ADMIN', 'RRHH'])).toEqual([['people.manage']]);
  });
});

describe('Centros de Costo: lectura compartida con Gestión de Personas', () => {
  it('people.view consulta; no crea, modifica ni elimina', () => {
    expect(equivalentPermissions('cost-centers', 'GET', ['ADMIN', 'RRHH'])).toEqual([['payroll.view'], ['people.view']]);
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      expect(equivalentPermissions('cost-centers', method, ['ADMIN'])).toEqual([['payroll.manage']]);
    }
    // Otras áreas no se ven afectadas.
    expect(equivalentPermissions('payroll-periods', 'GET', ['ADMIN', 'RRHH'])).toEqual([['payroll.view']]);
  });
});
