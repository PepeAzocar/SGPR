import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { EmployeeBankAccountsService } from './employee-bank-accounts.service.js';
import { CreateEmployeeBankAccountDto } from './dto/create-employee-bank-account.dto.js';
import { UpdateEmployeeBankAccountDto } from './dto/update-employee-bank-account.dto.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';

/** Número de cuenta completo solo con people.bank.reveal; el resto ve los 4 últimos dígitos. */
export function maskAccounts<T>(value: T, reveal: boolean): T {
  if (reveal || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => maskAccounts(v, reveal)) as T;
  // Solo objetos planos: Date, Decimal y otros tipos se entregan intactos.
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, k === 'accountNumber' && typeof v === 'string' ? `•••• ${v.replace(/\s/g, '').slice(-4)}` : maskAccounts(v, reveal)])) as T;
}
const canReveal = (u: AuthenticatedUser | undefined) => hasEffectivePermission(u, 'people.bank.reveal');
/** Un número enmascarado devuelto por el formulario nunca reemplaza el número real. */
const dropMasked = <T extends { accountNumber?: string }>(dto: T) => { if (dto.accountNumber?.startsWith('•')) delete dto.accountNumber; return dto; };

@UseGuards(RolesGuard)
@Roles('ADMIN', 'RRHH')
@Controller('employee-bank-accounts')
export class EmployeeBankAccountsController {
  constructor(private readonly employeeBankAccountsService: EmployeeBankAccountsService) {}

  @Post()
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  create(@Body() dto: CreateEmployeeBankAccountDto, @CurrentUser() user: AuthenticatedUser) {
    return this.employeeBankAccountsService.create(dto, user?.email ?? null);
  }

  @Get()
  async findAll(@Query('employeeId') employeeId: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return maskAccounts(await this.employeeBankAccountsService.findAll(employeeId), canReveal(user));
  }

  /** Bitácora de cambios del registro bancario del colaborador. */
  @Get('changes')
  async changes(@Query('employeeId') employeeId: string, @CurrentUser() user: AuthenticatedUser) {
    return maskAccounts(await this.employeeBankAccountsService.changes(employeeId), canReveal(user));
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return maskAccounts(await this.employeeBankAccountsService.findOne(id), canReveal(user));
  }

  @Patch(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeBankAccount' }, { from: 'body', key: 'employeeId' })
  update(@Param('id') id: string, @Body() dto: UpdateEmployeeBankAccountDto, @CurrentUser() user: AuthenticatedUser) {
    return this.employeeBankAccountsService.update(id, dropMasked(dto), user?.email ?? null);
  }

  @Delete(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeBankAccount' })
  remove(@Param('id') id: string) {
    return this.employeeBankAccountsService.remove(id);
  }
}
