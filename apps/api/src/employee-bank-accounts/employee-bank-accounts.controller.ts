import { ProtectOwnRemuneration } from '../common/identity/own-remuneration.guard.js';
import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { PrismaService } from '../prisma/prisma.service.js';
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
  constructor(private readonly employeeBankAccountsService: EmployeeBankAccountsService, private readonly prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  /**
   * DP-02: separación por empresa. Con empresas asignadas (UserLegalEntityScope), solo colaboradores con
   * contrato en ellas; payroll.scope.global (o un proceso interno) no restringe. Mismo criterio que Nómina.
   */
  private async inScope(employeeId: string) {
    const ids = await this.scope.employeeIds();
    if (ids && !ids.includes(employeeId)) throw new ForbiddenException('El colaborador no pertenece a las empresas de su alcance');
  }
  private async accountInScope(id: string) {
    const a = await this.prisma.employeeBankAccount.findUnique({ where: { id }, select: { employeeId: true } });
    if (a) await this.inScope(a.employeeId);
  }

  /** DP-02: cada entrega de un número completo queda en dp_acceso (inalterable) como REVELACION, por cuenta. */
  private async disclose<T extends { id: string; employeeId: string }>(rows: T[], user: AuthenticatedUser | undefined, ip: string | undefined, route: string) {
    if (!canReveal(user) || !rows.length) return;
    await this.prisma.dpAccess.createMany({ data: rows.map((r) => ({ userId: user!.userId, userEmail: user!.email ?? '', category: 'BANCARIO', kind: 'REVELACION', route, resourceId: r.id, employeeId: r.employeeId, ip: (ip ?? '').slice(0, 64) })) });
  }

  @Post()
  @ProtectOwnRemuneration({ from: 'body', key: 'employeeId' })
  async create(@Body() dto: CreateEmployeeBankAccountDto, @CurrentUser() user: AuthenticatedUser) {
    await this.inScope(dto.employeeId);
    // DP-02: la respuesta también se enmascara (antes devolvía el número completo a quien registraba).
    return maskAccounts(await this.employeeBankAccountsService.create(dto, user?.email ?? null), canReveal(user));
  }

  @Get()
  async findAll(@Query('employeeId') employeeId: string | undefined, @CurrentUser() user: AuthenticatedUser, @Req() req: { ip?: string }) {
    if (employeeId) await this.inScope(employeeId);
    const ids = await this.scope.employeeIds();
    const rows = (await this.employeeBankAccountsService.findAll(employeeId)).filter((r) => !ids || ids.includes(r.employeeId));
    await this.disclose(rows, user, req?.ip, '/employee-bank-accounts');
    return maskAccounts(rows, canReveal(user));
  }

  /** Bitácora de cambios del registro bancario del colaborador. */
  @Get('changes')
  async changes(@Query('employeeId') employeeId: string, @CurrentUser() user: AuthenticatedUser) {
    await this.inScope(employeeId);
    return maskAccounts(await this.employeeBankAccountsService.changes(employeeId), canReveal(user));
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Req() req: { ip?: string }) {
    const row = await this.employeeBankAccountsService.findOne(id);
    await this.inScope(row.employeeId);
    await this.disclose([row], user, req?.ip, '/employee-bank-accounts/:id');
    return maskAccounts(row, canReveal(user));
  }

  @Patch(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeBankAccount' }, { from: 'body', key: 'employeeId' })
  async update(@Param('id') id: string, @Body() dto: UpdateEmployeeBankAccountDto, @CurrentUser() user: AuthenticatedUser) {
    await this.accountInScope(id);
    const target = (dto as { employeeId?: string }).employeeId;
    if (target) await this.inScope(target);
    return maskAccounts(await this.employeeBankAccountsService.update(id, dropMasked(dto), user?.email ?? null), canReveal(user));
  }

  @Delete(':id')
  @ProtectOwnRemuneration({ from: 'param', key: 'id', model: 'employeeBankAccount' })
  async remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.accountInScope(id);
    return maskAccounts(await this.employeeBankAccountsService.remove(id), canReveal(user));
  }
}
