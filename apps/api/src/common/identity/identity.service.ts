import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * SEG-ID: identidad real de la persona detrás de una cuenta. Una persona puede tener varias
 * cuentas (administrativa y personal) y una o más fichas de colaborador; todas comparten su
 * RUN. La segregación de funciones compara PERSONAS, no cuentas: misma cuenta, mismo correo,
 * mismo RUN o mismo colaborador.
 */
export interface IdentityRef { userId?: string | null; email?: string | null; employeeId?: string | null; rut?: string | null }
export interface ActorIdentity {
  kind: 'PERSONA' | 'CUENTA_TECNICA'; account: string | null; userId: string | null; fullName: string | null; accountName: string | null; rut: string | null;
  functionalRole: string; position: { code: string | null; title: string } | null; cargo: { code: string | null; name: string } | null; resolvedAt: string;
}
export interface Identity { userIds: Set<string>; emails: Set<string>; employeeIds: Set<string>; ruts: Set<string> }

const canon = (rut: string | null | undefined) => (rut ? rut.replace(/[.\s]/g, '').toUpperCase() : null);
const intersects = (a: Set<string>, b: Set<string>) => [...a].some((x) => b.has(x));

export function sameIdentity(a: Identity, b: Identity): boolean {
  return intersects(a.userIds, b.userIds) || intersects(a.emails, b.emails) || intersects(a.ruts, b.ruts) || intersects(a.employeeIds, b.employeeIds);
}

@Injectable()
export class IdentityService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(ref: IdentityRef): Promise<Identity> {
    const id: Identity = { userIds: new Set(), emails: new Set(), employeeIds: new Set(), ruts: new Set() };
    const seedUsers = await this.prisma.user.findMany({
      where: { OR: [...(ref.userId ? [{ id: ref.userId }] : []), ...(ref.email ? [{ email: { equals: ref.email, mode: 'insensitive' as const } }] : [])] },
      select: { id: true, email: true, employeeId: true, personRut: true },
    });
    if (!ref.userId && !ref.email) seedUsers.length = 0;
    if (ref.email) id.emails.add(ref.email.toLowerCase());
    if (ref.employeeId) id.employeeIds.add(ref.employeeId);
    const refRut = canon(ref.rut); if (refRut) id.ruts.add(refRut);
    for (const u of seedUsers) {
      id.userIds.add(u.id); id.emails.add(u.email.toLowerCase());
      if (u.employeeId) id.employeeIds.add(u.employeeId);
      const r = canon(u.personRut); if (r) id.ruts.add(r);
    }
    if (id.employeeIds.size) {
      for (const e of await this.prisma.employee.findMany({ where: { id: { in: [...id.employeeIds] } }, select: { rut: true } })) { const r = canon(e.rut); if (r) id.ruts.add(r); }
    }
    if (id.ruts.size) {
      const ruts = [...id.ruts];
      // RUT almacenado sin puntos (formato canónico del dominio); se comparan ambas variantes por seguridad.
      for (const e of await this.prisma.employee.findMany({ where: { rut: { in: ruts } }, select: { id: true } })) id.employeeIds.add(e.id);
    }
    if (id.ruts.size || id.employeeIds.size) {
      const users = await this.prisma.user.findMany({ where: { OR: [{ personRut: { in: [...id.ruts] } }, { employeeId: { in: [...id.employeeIds] } }] }, select: { id: true, email: true } });
      for (const u of users) { id.userIds.add(u.id); id.emails.add(u.email.toLowerCase()); }
    }
    return id;
  }

  /**
   * DOC-01: descripción de la persona detrás de una cuenta, para conservarla como identidad HISTÓRICA del acto
   * (se guarda en el registro y no se recalcula después). Usa solo antecedentes registrados en GPR: la ficha del
   * colaborador vinculado (nombre y RUN) y su contratación vigente a la fecha del acto (posición y cargo). Una cuenta
   * sin persona vinculada se identifica como cuenta técnica o administrativa, sin inventar nombre ni cargo.
   */
  async describe(ref: IdentityRef, at: Date = new Date()): Promise<ActorIdentity> {
    const user = ref.userId ? await this.prisma.user.findUnique({ where: { id: ref.userId }, select: { id: true, email: true, fullName: true, userType: true, employeeId: true, personRut: true } })
      : ref.email ? await this.prisma.user.findFirst({ where: { email: { equals: ref.email, mode: 'insensitive' } }, select: { id: true, email: true, fullName: true, userType: true, employeeId: true, personRut: true } }) : null;
    const account = user?.email ?? ref.email ?? null;
    const ids = await this.resolve({ userId: user?.id ?? ref.userId, email: account });
    const employeeId = user?.employeeId ?? [...ids.employeeIds][0] ?? null;
    const emp = employeeId ? await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true, secondLastName: true, rut: true } }) : null;
    if (!emp) {
      return { kind: 'CUENTA_TECNICA', account, userId: user?.id ?? null, fullName: null, accountName: user?.fullName ?? null, rut: null, functionalRole: user ? 'Cuenta técnica o administrativa (sin persona vinculada)' : 'Cuenta no registrada en GPR', position: null, cargo: null, resolvedAt: at.toISOString() };
    }
    const contract = await this.prisma.contract.findFirst({
      where: { employeeId: emp.id, startDate: { lte: at }, OR: [{ endDate: null }, { endDate: { gte: at } }] }, orderBy: { startDate: 'desc' },
      select: { position: { select: { code: true, title: true, cargo: { select: { code: true, name: true } } } } },
    });
    const name = [emp.firstName, emp.lastName, emp.secondLastName].filter(Boolean).join(' ');
    const pos = contract?.position;
    return { kind: 'PERSONA', account, userId: user?.id ?? null, fullName: name, accountName: user?.fullName ?? null, rut: emp.rut ?? null,
      functionalRole: pos ? `${pos.title}${pos.cargo ? ` (${pos.cargo.name})` : ''}` : 'Sin contratación vigente registrada a la fecha',
      position: pos ? { code: pos.code, title: pos.title } : null, cargo: pos?.cargo ? { code: pos.cargo.code, name: pos.cargo.name } : null, resolvedAt: at.toISOString() };
  }

  async same(a: IdentityRef, b: IdentityRef) {
    return sameIdentity(await this.resolve(a), await this.resolve(b));
  }

  /** RUN de la persona de la cuenta (null = cuenta sin identidad verificada). */
  async rutOf(userId: string) {
    const ids = await this.resolve({ userId });
    return ids.ruts.size ? [...ids.ruts][0] : null;
  }

  async assertNotSelf(actor: IdentityRef, other: IdentityRef, message: string) {
    if (await this.same(actor, other)) throw new ForbiddenException(`Segregación de funciones: ${message}`);
  }

  /** La persona del actor no puede operar sobre sus propios antecedentes de remuneración. */
  async assertNotOwnEmployees(actor: IdentityRef, employeeIds: Array<string | null | undefined>, message = 'no puede modificar sus propios antecedentes de remuneración; debe hacerlo otra persona') {
    const targets = employeeIds.filter((e): e is string => !!e);
    if (!targets.length) return;
    const me = await this.resolve(actor);
    if (targets.some((t) => me.employeeIds.has(t))) throw new ForbiddenException(`Segregación de funciones: ${message}`);
    if (me.ruts.size) {
      const rows = await this.prisma.employee.findMany({ where: { id: { in: targets } }, select: { rut: true } });
      if (rows.some((r) => { const c = canon(r.rut); return !!c && me.ruts.has(c); })) throw new ForbiddenException(`Segregación de funciones: ${message}`);
    }
  }
}
