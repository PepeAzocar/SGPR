import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { PermissionsGuard } from '../common/guards/permissions.guard.js';
import { AddressTypesController, EmployeeAddressesController } from './employee-addresses.controller.js';
import { EmployeePhonesController, PhoneTypesController } from '../employee-phones/employee-phones.controller.js';

type User = { role: string; permissions: string[] };

function canActivate(controller: Function, handler: string, user: User): boolean {
  const context = {
    getHandler: () => controller.prototype[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  return new PermissionsGuard(new Reflector()).canActivate(context);
}

const employee: User = { role: 'EMPLOYEE', permissions: [] };
const viewer: User = { role: 'EMPLOYEE', permissions: ['people.view'] };
const hrOperator: User = { role: 'EMPLOYEE', permissions: ['people.view', 'people.manage'] };
const legacyHr: User = { role: 'RRHH', permissions: [] };

describe('RBAC de mantenedores asociados a Persona', () => {
  for (const controller of [EmployeeAddressesController, EmployeePhonesController]) {
    it(`${controller.name}: consulta con people.view, escritura con people.manage`, () => {
      expect(canActivate(controller, 'list', employee)).toBe(false);
      expect(canActivate(controller, 'list', viewer)).toBe(true);
      for (const handler of ['create', 'update', 'annul']) {
        expect(canActivate(controller, handler, viewer)).toBe(false);
        expect(canActivate(controller, handler, hrOperator)).toBe(true);
        expect(canActivate(controller, handler, legacyHr)).toBe(true);
      }
    });
  }

  for (const controller of [AddressTypesController, PhoneTypesController]) {
    it(`${controller.name}: catálogo modificable solo con utilities.manage`, () => {
      expect(canActivate(controller, 'list', viewer)).toBe(true);
      expect(canActivate(controller, 'create', hrOperator)).toBe(false);
      expect(canActivate(controller, 'create', legacyHr)).toBe(false);
      expect(canActivate(controller, 'create', { role: 'EMPLOYEE', permissions: ['utilities.manage'] })).toBe(true);
    });
  }
});
