import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service.js';
import { IdentityService } from './identity.service.js';

/**
 * SEG-ID: de dónde sale el colaborador afectado por la operación.
 *  - { body | param: 'employeeId' }                         → el valor es el colaborador.
 *  - { param | body: 'id', model: 'contract' }              → registro cuyo campo employeeId (o `field`) lo indica.
 *  - { ..., model: 'familyChargeRecognition', field: 'familyMemberId', via: 'familyMember' } → una indirección.
 * El valor puede ser un arreglo (operaciones masivas).
 */
export interface EmployeeSource { from: 'body' | 'param'; key: string; model?: string; field?: string; via?: string }
export const OWN_REMUNERATION_KEY = 'ownRemunerationSources';
/** Impide que la PERSONA del usuario (cualquiera de sus cuentas) opere sobre sus propios antecedentes de remuneración. */
export const ProtectOwnRemuneration = (...sources: EmployeeSource[]) => SetMetadata(OWN_REMUNERATION_KEY, sources);

type Finder = { findMany(args: unknown): Promise<Array<Record<string, string | null>>> };

@Injectable()
export class OwnRemunerationGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService, private readonly identity: IdentityService) {}

  private async lookup(model: string, ids: string[], field: string) {
    const delegate = (this.prisma as unknown as Record<string, Finder>)[model];
    if (!delegate) throw new Error(`Modelo desconocido en ProtectOwnRemuneration: ${model}`);
    const rows = await delegate.findMany({ where: { id: { in: ids } }, select: { [field]: true } });
    return rows.map((r) => r[field]).filter((v): v is string => !!v);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const sources = this.reflector.getAllAndOverride<EmployeeSource[]>(OWN_REMUNERATION_KEY, [context.getHandler(), context.getClass()]);
    if (!sources?.length) return true;
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    if (!user?.userId) return true; // sin sesión: lo resuelve la autenticación
    const employeeIds: string[] = [];
    for (const s of sources) {
      const raw = (s.from === 'body' ? req.body : req.params)?.[s.key];
      const values = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (!values.length) continue;
      if (!s.model) { employeeIds.push(...values); continue; }
      let found = await this.lookup(s.model, values, s.field ?? 'employeeId');
      if (s.via) found = await this.lookup(s.via, found, 'employeeId');
      employeeIds.push(...found);
    }
    await this.identity.assertNotOwnEmployees({ userId: user.userId, email: user.email, employeeId: user.employeeId }, employeeIds);
    return true;
  }
}
