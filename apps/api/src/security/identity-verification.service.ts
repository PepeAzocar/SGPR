import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { IdentityService, sameIdentity, type Identity } from '../common/identity/identity.service.js';
import { checkRut } from '../common/validators/rut.util.js';

type Tx = Prisma.TransactionClient;
export type IdentityLevel = 'DECLARADO' | 'VALIDADO' | 'VERIFICADO';
export const DOCUMENTS = ['CEDULA_IDENTIDAD', 'PASAPORTE', 'OTRO_DOCUMENTO_OFICIAL'] as const;
export interface VerificationInput { rut?: string; documento?: string; evidencia?: string; vincular?: boolean }
export interface Coincidence { tipo: 'CUENTA' | 'FICHA'; ref: string; userId?: string; privilegiada: boolean }

const MANAGE = 'security.manage';

/**
 * IDN-01 (cierre) — Verificación de identidades administrativas, sin servicios externos.
 *
 * - DECLARADO: la persona informa su RUN; si coincide con otra cuenta o ficha queda como SOLICITUD sin efecto
 *   (no se vincula nada automáticamente).
 * - VALIDADO: formato y dígito verificador correctos y sin coincidencias: rige para la segregación de funciones,
 *   pero NO acredita identidad (el dígito verificador no prueba quién es la persona).
 * - VERIFICADO: un administrador autorizado DISTINTO compara el RUN con un documento oficial, lo digita de nuevo y
 *   deja evidencia; o, una sola vez, el procedimiento local excepcional del administrador inicial.
 *
 * Cadena de verificación: nadie puede elevar, verificar, corregir ni administrar a la persona que verificó su
 * identidad (ni a quien verificó a esta, etc.). Así una cuenta alternativa verificada por una persona nunca le
 * sirve para autoaprobarse.
 */
@Injectable()
export class IdentityVerificationService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService) {}

  // ── Consultas ─────────────────────────────────────────────────────────────────────────────
  async levelOf(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, personRut: true, identityLevel: true, identityVerifiedAt: true, identityVerifiedBy: true, identityVerifiedById: true, identityVerifiedVia: true } });
    if (!u) throw new NotFoundException('Usuario no encontrado');
    return { ...u, nivel: (u.personRut ? (u.identityLevel ?? 'VALIDADO') : null) as IdentityLevel | null };
  }

  /** Coincidencias del RUN con OTRAS cuentas o fichas (no se vinculan solas). */
  async coincidences(rut: string, userId: string | null, employeeId: string | null): Promise<Coincidence[]> {
    const users = await this.prisma.user.findMany({ where: { ...(userId ? { id: { not: userId } } : {}), OR: [{ personRut: rut }, { employee: { rut } }] }, select: { id: true, email: true, role: true, _count: { select: { accessRoles: true } } } });
    const emps = await this.prisma.employee.findMany({ where: { rut, ...(employeeId ? { id: { not: employeeId } } : {}), user: { is: null } }, select: { id: true, firstName: true, lastName: true } });
    return [
      ...users.map((u) => ({ tipo: 'CUENTA' as const, ref: u.email, userId: u.id, privilegiada: u._count.accessRoles > 0 || u.role === 'ADMIN' || u.role === 'RRHH' })),
      ...emps.map((e) => ({ tipo: 'FICHA' as const, ref: `ficha ${[e.firstName, e.lastName].filter(Boolean).join(' ')}`, privilegiada: false })),
    ];
  }

  /** Personas que verificaron (directa o indirectamente) la identidad del actor. */
  async ancestry(userId: string): Promise<Identity[]> {
    const out: Identity[] = [];
    const seen = new Set<string>();
    let frontier = [...(await this.identity.resolve({ userId })).userIds];
    for (let depth = 0; depth < 25 && frontier.length; depth++) {
      const rows = await this.prisma.user.findMany({ where: { id: { in: frontier } }, select: { identityVerifiedById: true } });
      const next: string[] = [];
      for (const r of rows) {
        if (!r.identityVerifiedById || seen.has(r.identityVerifiedById)) continue;
        seen.add(r.identityVerifiedById);
        const who = await this.identity.resolve({ userId: r.identityVerifiedById });
        out.push(who);
        next.push(...who.userIds);
      }
      frontier = next;
    }
    return out;
  }

  /** Segregación: ni la propia persona (cualquiera de sus cuentas) ni quienes verificaron su identidad. */
  async assertNotSelfOrVerifier(actor: AuthenticatedUser, target: { userId?: string | null; email?: string | null; employeeId?: string | null; rut?: string | null }, what: string) {
    await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, target, `${what} de su propia persona (cualquiera de sus cuentas) los realiza otro administrador`);
    if (!actor.userId) return;
    const ancestors = await this.ancestry(actor.userId);
    if (!ancestors.length) return;
    const t = await this.identity.resolve(target);
    if (ancestors.some((a) => sameIdentity(a, t))) throw new ForbiddenException(`Segregación de funciones: ${what} de la persona que verificó su identidad (o de quien la verificó a ella) los realiza un administrador ajeno a esa cadena de verificación. Si toda la administración pertenece a esa cadena, use la «Autorización excepcional» (dos administradores independientes)`);
  }

  /** Quien administra Seguridad debe tener identidad VERIFICADA. */
  async assertActorVerified(actor: AuthenticatedUser) {
    if (!actor?.userId) throw new ForbiddenException('Identidad requerida');
    const me = await this.levelOf(actor.userId);
    if (me.nivel === 'VERIFICADO') return;
    throw new ForbiddenException(me.nivel
      ? `Identidad requerida: su RUN está ${me.nivel} pero no VERIFICADO. La validación del dígito verificador no acredita identidad: otro administrador autorizado debe verificarla contra su documento (Seguridad → Usuarios → «Verificar identidad»).`
      : 'Identidad requerida: su cuenta no tiene RUN registrado. Declárelo en Seguridad → «Mi identidad»; luego otro administrador autorizado debe verificarlo contra su documento (el administrador inicial usa el procedimiento local excepcional).');
  }

  /** Toda cuenta que recibe roles necesita RUN; si un rol nuevo administra Seguridad, identidad VERIFICADA. */
  async assertPrivilegedTarget(target: { userId?: string | null; rut?: string | null; level?: IdentityLevel | null }, roleIds: string[], heldRoleIds: string[] = []) {
    const added = roleIds.filter((r) => !heldRoleIds.includes(r));
    if (!added.length) return;
    let rut = target.rut ?? null, level = target.level ?? (rut ? 'VALIDADO' : null);
    if (target.userId) { const l = await this.levelOf(target.userId); rut = l.personRut; level = l.nivel; }
    if (!rut) throw new BadRequestException('Las cuentas con roles administrativos deben tener una identidad individual: registre el RUN de la persona (o vincule su ficha de colaborador) antes de asignar roles');
    const admin = await this.prisma.accessRolePermission.count({ where: { roleId: { in: added }, permission: { code: MANAGE } } });
    if (admin && level !== 'VERIFICADO') throw new BadRequestException('Un rol que administra Seguridad (security.manage) solo se asigna a cuentas con identidad VERIFICADA por un administrador distinto («Verificar identidad»)');
  }

  async myIdentity(actor: AuthenticatedUser) {
    const l = await this.levelOf(actor.userId);
    const pending = await this.prisma.segIdentidadSolicitud.findFirst({ where: { userId: actor.userId, estado: 'PENDIENTE' }, select: { id: true, tipo: true, rutPropuesto: true, solicitadoEn: true } });
    return { email: l.email, rut: l.personRut, nivel: pending && !l.personRut ? 'DECLARADO' : l.nivel, verificadoPor: l.identityVerifiedBy, verificadoEn: l.identityVerifiedAt, via: l.identityVerifiedVia, solicitudPendiente: pending, registrada: !!l.personRut, verificada: l.nivel === 'VERIFICADO' };
  }

  async listRequests(estado?: string) {
    return this.prisma.segIdentidadSolicitud.findMany({ where: estado ? { estado } : {}, orderBy: { solicitadoEn: 'desc' }, take: 200, include: { user: { select: { email: true, fullName: true, personRut: true, identityLevel: true } } } });
  }

  // ── Declaración propia ────────────────────────────────────────────────────────────────────
  /**
   * La persona declara su RUN (una vez). Sin coincidencias queda VALIDADO (no acredita identidad). Con coincidencias
   * (otra cuenta o ficha con ese RUN) queda DECLARADO: una solicitud sin efecto, que solo un administrador distinto
   * puede aprobar tras verificar la identidad. No otorga ningún privilegio.
   */
  async declareOwn(actor: AuthenticatedUser, input: { personRut?: string; declaracion?: boolean }) {
    if (!input?.declaracion) throw new BadRequestException('Debe declarar que el RUN corresponde a su persona');
    const user = await this.prisma.user.findUnique({ where: { id: actor.userId } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.personRut) throw new ConflictException('Su cuenta ya tiene RUN registrado; un RUN erróneo se corrige con una solicitud de corrección aprobada por otro administrador');
    if (await this.prisma.segIdentidadSolicitud.count({ where: { userId: user.id, estado: 'PENDIENTE' } })) throw new ConflictException('Ya tiene una solicitud de identidad pendiente');
    const rut = this.canonical(input.personRut);
    const hits = await this.coincidences(rut, user.id, user.employeeId);
    return this.prisma.$transaction(async (tx) => {
      await this.actorCtx(tx, actor);
      if (hits.length) {
        const s = await tx.segIdentidadSolicitud.create({ data: { userId: user.id, tipo: 'DECLARACION', rutPropuesto: rut, motivo: 'Autodeclaración con coincidencias: requiere verificación administrativa', coincidencias: hits as unknown as Prisma.InputJsonValue, solicitadoPor: actor.email, solicitadoPorId: actor.userId } });
        await this.audit(tx, 'IDENTIDAD_DECLARADA', user, actor, { rut, nivel: 'DECLARADO', solicitud: s.id, coincidencias: hits.map((h) => h.ref), efecto: 'ninguno hasta su verificación' });
        return { nivel: 'DECLARADO' as IdentityLevel, solicitud: s.id, coincidencias: hits.length, mensaje: 'El RUN coincide con otra cuenta o ficha: quedó como declaración pendiente, sin efecto, hasta que otro administrador verifique su identidad' };
      }
      await tx.user.update({ where: { id: user.id }, data: { personRut: rut, identityLevel: 'VALIDADO', updatedBy: actor.email } });
      await this.audit(tx, 'IDENTIDAD_DECLARADA', user, actor, { rut, nivel: 'VALIDADO', nota: 'Formato y dígito verificador correctos, sin coincidencias. No acredita identidad.' });
      return { nivel: 'VALIDADO' as IdentityLevel, rut, mensaje: 'RUN validado formalmente (no verificado). Otro administrador debe verificarlo contra su documento.' };
    });
  }

  // ── Verificación administrativa ───────────────────────────────────────────────────────────
  async verify(actor: AuthenticatedUser, targetId: string, input: VerificationInput) {
    await this.assertActorVerified(actor);
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('Usuario no encontrado');
    const rut = this.canonical(input.rut);
    this.evidence(input);
    if (target.personRut && target.personRut !== rut) throw new ConflictException('El RUN digitado desde el documento no coincide con el registrado en la cuenta: si el registrado es erróneo, use «Corregir RUN» (requiere aprobación de otro administrador)');
    if (target.personRut && target.identityLevel === 'VERIFICADO') throw new ConflictException('La identidad de esta cuenta ya está verificada');
    const pending = await this.prisma.segIdentidadSolicitud.findFirst({ where: { userId: targetId, estado: 'PENDIENTE' } });
    if (pending?.tipo === 'CORRECCION') throw new ConflictException('La cuenta tiene una corrección de RUN pendiente: resuélvala primero');
    if (pending && pending.rutPropuesto !== rut) throw new ConflictException('El RUN del documento no coincide con el declarado por la persona: rechace la declaración pendiente');
    await this.assertNotSelfOrVerifier(actor, { userId: target.id, email: target.email, employeeId: target.employeeId, rut }, 'La verificación de identidad');
    const hits = target.personRut ? [] : await this.coincidences(rut, target.id, target.employeeId);
    await this.assertLinkable(actor, hits, input.vincular);
    return this.prisma.$transaction(async (tx) => {
      await this.actorCtx(tx, actor);
      await this.applyVerified(tx, target, rut, actor, 'ADMINISTRATIVA');
      if (pending) await tx.segIdentidadSolicitud.update({ where: { id: pending.id }, data: { estado: 'APROBADA', resueltoPor: actor.email, resueltoPorId: actor.userId, resueltoEn: new Date(), resolucion: 'Identidad verificada contra documento', evidenciaVerificacion: this.evidenceText(input) } });
      await this.audit(tx, 'IDENTIDAD_VERIFICADA', target, actor, { rut, documento: input.documento, evidencia: input.evidencia?.trim(), vinculadas: hits.map((h) => h.ref), solicitud: pending?.id ?? null });
      return this.levelOfTx(tx, target.id);
    });
  }

  /** Alta de una cuenta cuyo RUN ya existe en otra cuenta o ficha: solo con verificación y vinculación explícitas. */
  async verifyOnCreate(tx: Tx, actor: AuthenticatedUser, user: { id: string; email: string; personRut: string | null }, input: VerificationInput, hits: Coincidence[]) {
    await this.actorCtx(tx, actor);
    await this.applyVerified(tx, user, user.personRut!, actor, 'ADMINISTRATIVA');
    await this.audit(tx, 'IDENTIDAD_VERIFICADA', user, actor, { rut: user.personRut, documento: input.documento, evidencia: input.evidencia?.trim(), vinculadas: hits.map((h) => h.ref), alta: true });
  }

  /** Revisión previa del alta: devuelve las coincidencias que exigen verificación y vinculación explícitas. */
  async checkNewAccount(actor: AuthenticatedUser, rut: string | null, employeeId: string | null, input?: VerificationInput) {
    if (!rut) return [];
    const hits = await this.coincidences(rut, null, employeeId);
    if (!hits.length && !input) return [];
    if (input) {
      if (this.canonical(input.rut) !== rut) throw new BadRequestException('El RUN digitado desde el documento no coincide con el de la cuenta');
      this.evidence(input);
      await this.assertLinkable(actor, hits, input.vincular);
      return hits;
    }
    throw new ConflictException({ message: `El RUN ya figura en otra cuenta o ficha (${hits.map((h) => h.ref).join(', ')}). No se vincula automáticamente: cree la cuenta con «verificación de identidad» (documento, evidencia y confirmación de vinculación).`, motivos: hits.map((h) => h.ref) });
  }

  // ── Corrección de RUN (autorización independiente) ───────────────────────────────────────
  async requestCorrection(actor: AuthenticatedUser, targetId: string, input: { rutNuevo?: string; motivo?: string; evidencia?: string }) {
    await this.assertActorVerified(actor);
    const target = await this.prisma.user.findUnique({ where: { id: targetId }, include: { employee: { select: { rut: true } } } });
    if (!target) throw new NotFoundException('Usuario no encontrado');
    if (!target.personRut) throw new BadRequestException('La cuenta no tiene RUN: use la declaración o «Verificar identidad»');
    const rut = this.canonical(input.rutNuevo);
    if (rut === target.personRut) throw new BadRequestException('El RUN nuevo es igual al registrado');
    if ((input.motivo ?? '').trim().length < 15) throw new BadRequestException('Indique el motivo de la corrección (mínimo 15 caracteres)');
    if ((input.evidencia ?? '').trim().length < 20) throw new BadRequestException('Describa la evidencia documental (mínimo 20 caracteres)');
    const empRut = target.employee?.rut ? target.employee.rut.replace(/[.\s]/g, '').toUpperCase() : null;
    if (empRut && empRut !== rut) throw new ConflictException('La cuenta está vinculada a una ficha de colaborador con otro RUN: corrija primero la ficha en Gestión de Personas (o retire el vínculo)');
    if (await this.prisma.segIdentidadSolicitud.count({ where: { userId: targetId, estado: 'PENDIENTE' } })) throw new ConflictException('Ya existe una solicitud de identidad pendiente para esta cuenta');
    await this.assertNotSelfOrVerifier(actor, { userId: target.id, email: target.email, employeeId: target.employeeId, rut: target.personRut }, 'La corrección de identidad');
    await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, { rut }, 'no puede asignar su propio RUN a otra cuenta');
    const hits = await this.coincidences(rut, target.id, target.employeeId);
    return this.prisma.$transaction(async (tx) => {
      await this.actorCtx(tx, actor);
      const s = await tx.segIdentidadSolicitud.create({ data: { userId: target.id, tipo: 'CORRECCION', rutAnterior: target.personRut, rutPropuesto: rut, motivo: input.motivo!.trim(), evidencia: input.evidencia!.trim(), coincidencias: hits as unknown as Prisma.InputJsonValue, solicitadoPor: actor.email, solicitadoPorId: actor.userId } });
      await this.audit(tx, 'IDENTIDAD_CORRECCION_SOLICITADA', target, actor, { solicitud: s.id, rutAnterior: target.personRut, rutPropuesto: rut, motivo: s.motivo, evidencia: s.evidencia, coincidencias: hits.map((h) => h.ref) });
      return s;
    });
  }

  async approve(actor: AuthenticatedUser, requestId: string, input: VerificationInput) {
    await this.assertActorVerified(actor);
    const s = await this.prisma.segIdentidadSolicitud.findUnique({ where: { id: requestId }, include: { user: true } });
    if (!s) throw new NotFoundException('Solicitud no encontrada');
    if (s.estado !== 'PENDIENTE') throw new ConflictException('La solicitud ya fue resuelta');
    if (s.tipo === 'DECLARACION') return this.verify(actor, s.userId, input);
    this.evidence(input);
    if (this.canonical(input.rut) !== s.rutPropuesto) throw new BadRequestException('El RUN digitado desde el documento no coincide con el propuesto en la corrección');
    if (s.solicitadoPorId) await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, { userId: s.solicitadoPorId, email: s.solicitadoPor }, 'quien solicitó la corrección no puede aprobarla; debe hacerlo otro administrador');
    const target = s.user;
    await this.assertNotSelfOrVerifier(actor, { userId: target.id, email: target.email, employeeId: target.employeeId, rut: target.personRut }, 'La corrección de identidad');
    await this.identity.assertNotSelf({ userId: actor.userId, email: actor.email, employeeId: actor.employeeId }, { rut: s.rutPropuesto }, 'no puede asignar su propio RUN a otra cuenta');
    const hits = await this.coincidences(s.rutPropuesto, target.id, target.employeeId);
    await this.assertLinkable(actor, hits, input.vincular);
    return this.prisma.$transaction(async (tx) => {
      await this.actorCtx(tx, actor);
      await tx.segIdentidadSolicitud.update({ where: { id: s.id }, data: { estado: 'APROBADA', resueltoPor: actor.email, resueltoPorId: actor.userId, resueltoEn: new Date(), resolucion: 'Corrección aprobada tras verificar el documento', evidenciaVerificacion: this.evidenceText(input) } });
      await tx.$executeRaw`SELECT set_config('gpr.identity_correction', ${s.id}, true)`;
      await this.applyVerified(tx, target, s.rutPropuesto, actor, 'CORRECCION');
      await tx.portalSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'IDENTIDAD_CORREGIDA' } });
      await this.audit(tx, 'IDENTIDAD_CORREGIDA', target, actor, { solicitud: s.id, rutAnterior: s.rutAnterior, rutNuevo: s.rutPropuesto, solicitadoPor: s.solicitadoPor, documento: input.documento, evidencia: input.evidencia?.trim(), vinculadas: hits.map((h) => h.ref) });
      return this.levelOfTx(tx, target.id);
    });
  }

  async reject(actor: AuthenticatedUser, requestId: string, motivo?: string) {
    await this.assertActorVerified(actor);
    if ((motivo ?? '').trim().length < 10) throw new BadRequestException('Indique el motivo del rechazo (mínimo 10 caracteres)');
    const s = await this.prisma.segIdentidadSolicitud.findUnique({ where: { id: requestId }, include: { user: true } });
    if (!s) throw new NotFoundException('Solicitud no encontrada');
    if (s.estado !== 'PENDIENTE') throw new ConflictException('La solicitud ya fue resuelta');
    await this.assertNotSelfOrVerifier(actor, { userId: s.user.id, email: s.user.email, employeeId: s.user.employeeId }, 'La resolución de solicitudes de identidad');
    return this.prisma.$transaction(async (tx) => {
      await this.actorCtx(tx, actor);
      const r = await tx.segIdentidadSolicitud.update({ where: { id: s.id }, data: { estado: 'RECHAZADA', resueltoPor: actor.email, resueltoPorId: actor.userId, resueltoEn: new Date(), resolucion: motivo!.trim() } });
      await this.audit(tx, 'IDENTIDAD_SOLICITUD_RECHAZADA', s.user, actor, { solicitud: s.id, tipo: s.tipo, rutPropuesto: s.rutPropuesto, motivo: motivo!.trim() });
      return r;
    });
  }

  // ── Auxiliares ───────────────────────────────────────────────────────────────────────────
  canonical(input?: string) {
    const c = checkRut(input ?? '');
    if (!c.valid) throw new BadRequestException(c.reason === 'DV' ? 'RUN con dígito verificador incorrecto' : 'RUN con formato inválido');
    return c.normalized;
  }
  private evidence(input: VerificationInput) {
    if (!DOCUMENTS.includes(input.documento as (typeof DOCUMENTS)[number])) throw new BadRequestException(`Indique el documento revisado (${DOCUMENTS.join(', ')})`);
    if ((input.evidencia ?? '').trim().length < 20) throw new BadRequestException('Describa la evidencia de la verificación (mínimo 20 caracteres: documento, número de serie, fecha y forma de la revisión)');
  }
  private evidenceText(input: VerificationInput) { return `${input.documento}: ${input.evidencia?.trim()}`; }
  private async assertLinkable(actor: AuthenticatedUser, hits: Coincidence[], vincular?: boolean) {
    if (!hits.length) return;
    if (!vincular) throw new ConflictException({ message: `El RUN coincide con ${hits.map((h) => h.ref).join(', ')}. La vinculación no es automática: confirme que verificó que se trata de la MISMA persona («vincular»).`, motivos: hits.map((h) => h.ref) });
    for (const h of hits.filter((x) => x.userId)) await this.assertNotSelfOrVerifier(actor, { userId: h.userId }, 'La vinculación de identidad');
  }
  private async applyVerified(tx: Tx, target: { id: string; personRut?: string | null }, rut: string, actor: AuthenticatedUser, via: string) {
    await tx.user.update({ where: { id: target.id }, data: { personRut: rut, identityLevel: 'VERIFICADO', identityVerifiedAt: new Date(), identityVerifiedBy: actor.email, identityVerifiedById: actor.userId, identityVerifiedVia: via, updatedBy: actor.email } });
  }
  private async levelOfTx(tx: Tx, userId: string) {
    return tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, personRut: true, identityLevel: true, identityVerifiedBy: true, identityVerifiedAt: true, identityVerifiedVia: true } });
  }
  /** Actor de la aplicación para la bitácora automática de cambios de identidad (trigger). */
  async actorCtx(tx: Tx, actor: AuthenticatedUser) { await tx.$executeRaw`SELECT set_config('gpr.identity_actor', ${actor.email}, true)`; }
  private audit(tx: Tx, action: string, target: { id: string; email: string }, actor: AuthenticatedUser, detail: Record<string, unknown>) {
    return tx.securityAuditLog.create({ data: { action, targetUserId: target.id, targetEmail: target.email, performedById: actor.userId, performedBy: actor.email, detail: detail as Prisma.InputJsonValue } });
  }
}
