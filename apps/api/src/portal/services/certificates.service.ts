import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { buildPdf, type PdfLine } from '../../common/pdf/simple-pdf.js';
import { DocumentManagementService, identHeader, type DocumentIdent } from '../../document-management/document-management.service.js';
import { readStoredFile, sha256Of } from '../../medical-leaves/private-storage.js';
import { base32Encode } from '../security/portal-crypto.js';
import { portalConfig } from '../portal-config.js';
import { type Day, dayOf, diffDays } from '../engine/days.js';
import { todayDay, VacationService, type EmploymentContext } from './vacation.service.js';
import { PortalAuditService } from './portal-audit.service.js';
import { PortalNotificationsService } from './notifications.service.js';
import type { Actor } from './absence-requests.service.js';

const fmt = (d: Day) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const clp = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** Antigüedad en años, meses y días entre dos fechas (inclusive el día inicial). */
export function seniority(from: Day, to: Day) {
  let y = Number(to.slice(0, 4)) - Number(from.slice(0, 4));
  let m = Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  let d = Number(to.slice(8, 10)) - Number(from.slice(8, 10));
  if (d < 0) { m--; d += new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, 0)).getUTCDate(); }
  if (m < 0) { y--; m += 12; }
  return { years: Math.max(y, 0), months: Math.max(m, 0), days: Math.max(d, 0) };
}
const seniorityText = (s: { years: number; months: number; days: number }) => [`${s.years} año${s.years === 1 ? '' : 's'}`, `${s.months} mes${s.months === 1 ? '' : 'es'}`, `${s.days} día${s.days === 1 ? '' : 's'}`].join(', ');

/** Código de verificación legible (sin caracteres ambiguos): XXXX-XXXX-XXXX. */
export const newVerificationCode = () => base32Encode(randomBytes(8)).slice(0, 12).replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3');
export const normalizeCode = (c: string) => String(c ?? '').toUpperCase().replace(/[^A-Z2-7]/g, '').replace(/(.{4})(.{4})(.{4}).*/, '$1-$2-$3');

/**
 * Certificados laborales autogenerados desde información oficial de GPR (contratos, liquidaciones
 * cerradas y registros de capacitación). Cada emisión es un documento de Gestión Documental con número
 * único, SHA-256 y código de verificación pública limitada. No incluye cálculos simulados.
 */
@Injectable()
export class CertificatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vac: VacationService,
    private readonly gd: DocumentManagementService,
    private readonly audit: PortalAuditService,
    private readonly notifications: PortalNotificationsService,
  ) {}

  types(portalOnly: boolean) {
    return this.prisma.certificateType.findMany({ where: { active: true, ...(portalOnly ? { portalVisible: true } : {}) }, orderBy: { code: 'asc' } });
  }

  private async nextNumber(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('cert_emitido_numero'))`;
    const base = `CERT-${todayDay().slice(0, 4)}-`;
    const last = await tx.issuedCertificate.findFirst({ where: { number: { startsWith: base } }, orderBy: { number: 'desc' }, select: { number: true } });
    return `${base}${String((last ? Number(last.number.slice(base.length)) || 0 : 0) + 1).padStart(6, '0')}`;
  }

  // ── Contenido por generador ───────────────────────────────────────────────────────────────────
  private async seniorityLines(ctx: EmploymentContext, today: Day) {
    const until = ctx.terminated && ctx.chainEnd ? ctx.chainEnd : today;
    const s = seniority(ctx.referenceDate, until);
    return {
      lines: [
        `Fecha de ingreso: ${fmt(ctx.referenceDate)}`,
        `Cargo actual: ${ctx.contract.position}`,
        `Tipo de contrato: ${ctx.contract.typeName}${ctx.contract.endDate ? ` (término ${fmt(ctx.contract.endDate)})` : ''}`,
        `Jornada: ${ctx.contract.weeklyHours} horas semanales`,
        `Situación: ${ctx.terminated ? `relación laboral terminada el ${fmt(ctx.chainEnd!)}` : 'relación laboral vigente'}`,
        { text: `Antigüedad ${ctx.terminated ? 'total' : `al ${fmt(today)}`}: ${seniorityText(s)}`, bold: true, gap: 6 },
        ...(ctx.contracts.length > 1 ? [{ text: 'Contratos considerados:', gap: 6 }, ...ctx.contracts.map((c) => `  N° ${c.number}: desde ${fmt(c.startDate)}${c.endDate ? ` hasta ${fmt(c.endDate)}` : ' (vigente)'}`)] : []),
      ] as Array<PdfLine | string>,
      data: { ingreso: ctx.referenceDate, hasta: until, antiguedad: s },
    };
  }

  private async incomeLines(ctx: EmploymentContext, params: { fromPeriod?: string; toPeriod?: string }) {
    const re = /^(\d{4})-(0[1-9]|1[0-2])$/;
    if (!params.fromPeriod || !params.toPeriod || !re.test(params.fromPeriod) || !re.test(params.toPeriod)) throw new BadRequestException('Indica el período (mes inicial y final, AAAA-MM)');
    if (params.toPeriod < params.fromPeriod) throw new BadRequestException('El mes final no puede ser anterior al inicial');
    const [fy, fm] = params.fromPeriod.split('-').map(Number), [ty, tm] = params.toPeriod.split('-').map(Number);
    if ((ty - fy) * 12 + (tm - fm) + 1 > 36) throw new BadRequestException('El período no puede superar 36 meses');
    // Solo liquidaciones cerradas (FINAL), vigentes y sin bloqueos: nunca abiertas, simuladas ni calculadas.
    const key = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
    const rows = (await this.prisma.payrollResult.findMany({
      where: { employeeId: ctx.employee.id, isCurrent: true, status: 'FINAL', isBlocked: false, contract: { legalEntityId: ctx.legalEntity.id }, payrollPeriod: { year: { gte: fy, lte: ty } } },
      include: { payrollPeriod: { select: { year: true, month: true } } },
      orderBy: [{ payrollPeriod: { year: 'asc' } }, { payrollPeriod: { month: 'asc' } }, { resultSequence: 'asc' }],
    })).filter((r) => { const k = key(r.payrollPeriod.year, r.payrollPeriod.month); return k >= key(fy, fm) && k <= key(ty, tm); });
    if (!rows.length) throw new BadRequestException('No hay liquidaciones cerradas en el período seleccionado. El certificado de rentas solo informa liquidaciones cerradas.');
    const t = { haberes: 0, imponible: 0, tributable: 0, noImponible: 0, salud: 0 };
    const detail = rows.map((r) => {
      const v = { haberes: Number(r.totalEarnings), imponible: Number(r.totalPensionable), tributable: Number(r.totalTaxable), noImponible: Number(r.nonTaxableEarnings), salud: Number(r.totalHealthBase) };
      for (const k of Object.keys(t) as Array<keyof typeof t>) t[k] += v[k];
      return { periodo: `${r.payrollPeriod.year}-${String(r.payrollPeriod.month).padStart(2, '0')}`, tipo: r.resultType, ...v };
    });
    return {
      lines: [
        `Período informado: ${MONTHS[fm - 1]} ${fy} a ${MONTHS[tm - 1]} ${ty}`,
        'Fuente: liquidaciones de remuneraciones cerradas registradas en GPR.',
        { text: 'Mes        Total haberes    Base imponible    Base tributable    No imponible', bold: true, gap: 8 },
        ...detail.map((d) => `${d.periodo}   ${clp(d.haberes).padStart(14)}    ${clp(d.imponible).padStart(14)}    ${clp(d.tributable).padStart(14)}    ${clp(d.noImponible).padStart(12)}`),
        { text: `Totales    ${clp(t.haberes).padStart(14)}    ${clp(t.imponible).padStart(14)}    ${clp(t.tributable).padStart(14)}    ${clp(t.noImponible).padStart(12)}`, bold: true, gap: 4 },
        { text: 'Base imponible: remuneración afecta a cotizaciones previsionales. Base tributable: remuneración afecta al impuesto único de segunda categoría.', gap: 8, size: 8 },
      ] as Array<PdfLine | string>,
      data: { periodos: detail, totales: t, liquidaciones: rows.map((r) => r.id) },
    };
  }

  private async trainingLines(ctx: EmploymentContext) {
    const rows = await this.prisma.employeeApsTraining.findMany({
      where: { employeeId: ctx.employee.id, status: { not: 'REJECTED' } },
      include: { trainingActivity: { include: { institution: { select: { name: true } } } } },
      orderBy: { registrationDate: 'asc' },
    });
    const statusText: Record<string, string> = { REGISTERED: 'Inscrito', IN_PROGRESS: 'En curso', APPROVED: 'Aprobado', FAILED: 'Reprobado', RECOGNIZED: 'Reconocido' };
    if (!rows.length) {
      return { lines: [{ text: 'No existen registros de capacitación disponibles en GPR para este trabajador.', bold: true, gap: 6 }, 'Este certificado no acredita actividades no registradas en el sistema.'] as Array<PdfLine | string>, data: { registros: 0 } };
    }
    return {
      lines: [
        'Actividades registradas en GPR:',
        ...rows.flatMap((r) => [
          { text: `${r.trainingActivity.name}`, bold: true, gap: 6 },
          `  Institución: ${r.trainingActivity.institution.name} · horas: ${r.trainingActivity.pedagogicalHours}`,
          `  Fechas: ${r.trainingActivity.startDate ? fmt(dayOf(r.trainingActivity.startDate)) : 's/i'} al ${r.trainingActivity.endDate ? fmt(dayOf(r.trainingActivity.endDate)) : 's/i'}`,
          `  Resultado: ${statusText[r.status] ?? r.status}${r.finalGrade !== null ? ` · nota ${Number(r.finalGrade)}` : ''}${r.attendancePercentage !== null ? ` · asistencia ${Number(r.attendancePercentage)}%` : ''}${r.recognitionResolution ? ` · acreditación ${r.recognitionResolution}` : ''}`,
        ] as Array<PdfLine | string>),
      ],
      data: { registros: rows.length, ids: rows.map((r) => r.id) },
    };
  }

  // ── Emisión ─────────────────────────────────────────────────────────────────────────────────
  async issue(employeeId: string, typeCode: string, params: { legalEntityId?: string | null; fromPeriod?: string; toPeriod?: string }, actor: Actor) {
    const type = await this.prisma.certificateType.findUnique({ where: { code: typeCode } });
    if (!type || !type.active || (actor.channel === 'PORTAL' && !type.portalVisible)) throw new BadRequestException('Certificado no disponible');
    if (type.signaturePolicy === 'OBLIGATORIA' && actor.channel === 'PORTAL') throw new BadRequestException('Este certificado requiere firma de un representante: solicítalo a Recursos Humanos');
    const ctx = await this.vac.context(employeeId, params.legalEntityId ?? null);
    if (actor.channel === 'ADMIN') await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, ctx.legalEntity.id);
    const today = todayDay();
    const content = type.generator === 'ANTIGUEDAD' ? await this.seniorityLines(ctx, today) : type.generator === 'RENTAS' ? await this.incomeLines(ctx, params) : await this.trainingLines(ctx);
    const issuedAt = new Date();
    const code = newVerificationCode();
    const verifyUrl = `${portalConfig().publicUrl}/verificar/${code}`;
    const cleanParams = { legalEntityId: ctx.legalEntity.id, ...(type.generator === 'RENTAS' ? { fromPeriod: params.fromPeriod, toPeriod: params.toPeriod } : {}) };
    const id = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const number = await this.nextNumber(tx);
      const render = (ident: DocumentIdent) => buildPdf({
        title: type.titleText,
        header: identHeader(ident, number),
        lines: [
          { text: `Certificado N° ${number}`, bold: true },
          `Emitido el ${fmt(today)} a las ${issuedAt.toISOString().slice(11, 16)} UTC`,
          { text: `${ctx.legalEntity.legalName ?? ctx.legalEntity.name}${ctx.legalEntity.rut ? `, RUT ${ctx.legalEntity.rut}` : ''}${ctx.legalEntity.address ? `, con domicilio en ${ctx.legalEntity.address}${ctx.legalEntity.city ? `, ${ctx.legalEntity.city}` : ''}` : ''}, certifica que:`, gap: 10 },
          { text: `${ctx.employee.fullName}${ctx.employee.rut ? `, RUT ${ctx.employee.rut}` : ''}`, bold: true, gap: 6 },
          ...content.lines,
          { text: type.purposeText ?? '', gap: 12 },
          { text: 'Documento autogenerado por GPR a partir de los registros oficiales del empleador. No requiere firma para su validez como certificado informativo; su autenticidad se verifica con el código indicado.', gap: 10, size: 8 },
          { text: `Código de verificación: ${code}`, bold: true, gap: 8 },
          `Verificación: ${verifyUrl}`,
        ],
        footer: `GPR · ${number} · verificación ${code}`,
      });
      const doc = await this.gd.createWithVersion(tx, {
        employeeId, legalEntityId: ctx.legalEntity.id, laborRegimeId: ctx.contract.laborRegimeId, categoryId: 'gdcat_certificado_laboral', title: `${type.name} ${number}`,
        sourceType: 'CERTIFICADO', sourceId: id, contractId: ctx.contract.id, isOfficial: true, status: 'VIGENTE', description: type.generator === 'RENTAS' ? `Período ${params.fromPeriod} a ${params.toPeriod}` : null,
      }, { render, mimeType: 'application/pdf', originalName: `${number}.pdf`, origin: 'GENERADO' }, actor.email);
      const cert = await tx.issuedCertificate.create({ data: {
        id, number, typeCode: type.code, typeVersion: type.version, employeeId, legalEntityId: ctx.legalEntity.id, issuedAt, issuedByUserId: actor.userId, issuedByEmail: actor.email,
        channel: actor.channel, params: cleanParams as Prisma.InputJsonValue, documentId: doc.document.id, versionId: doc.version.id, sha256: doc.version.sha256, verificationCode: code, status: 'EMITIDO',
      } });
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId, legalEntityId: ctx.legalEntity.id, eventType: 'CERTIFICADO_EMITIDO', entity: 'cert_emitido', entityId: id, after: { number, tipo: type.code, sha256: doc.version.sha256 }, documentId: doc.document.id, detail: { parametros: cleanParams, fuente: content.data } }, tx);
      return cert;
    });
    const owner = await this.prisma.user.findFirst({ where: { employeeId }, select: { id: true } });
    if (owner) await this.notifications.notify(this.prisma, { userId: owner.id, employeeId, kind: 'CERTIFICADO_DISPONIBLE', title: `Certificado ${result.number} disponible`, body: `Tu ${type.name.toLowerCase()} está disponible para descarga en Mis certificados.`, link: '/colaborador/certificados', email: actor.channel === 'ADMIN' });
    return this.present(result);
  }

  private present(c: Awaited<ReturnType<PrismaService['issuedCertificate']['findUniqueOrThrow']>>, typeName?: string) {
    return { id: c.id, number: c.number, typeCode: c.typeCode, typeName: typeName ?? null, issuedAt: c.issuedAt, channel: c.channel, params: c.params, sha256: c.sha256, verificationCode: c.verificationCode, status: c.status, annulReason: c.annulReason, documentId: c.documentId, verifyUrl: `${portalConfig().publicUrl}/verificar/${c.verificationCode}` };
  }

  async list(employeeId: string) {
    const [rows, types] = await Promise.all([this.prisma.issuedCertificate.findMany({ where: { employeeId }, orderBy: { issuedAt: 'desc' } }), this.prisma.certificateType.findMany()]);
    return rows.map((r) => this.present(r, types.find((t) => t.code === r.typeCode)?.name));
  }

  async adminList(actor: Actor, employeeId?: string) {
    const scope = await this.gd.scope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never);
    const [rows, types] = await Promise.all([this.prisma.issuedCertificate.findMany({ where: { ...(employeeId ? { employeeId } : {}), ...(scope ? { legalEntityId: { in: scope } } : {}) }, orderBy: { issuedAt: 'desc' }, take: 300 }), this.prisma.certificateType.findMany()]);
    return rows.map((r) => this.present(r, types.find((t) => t.code === r.typeCode)?.name));
  }

  /** Descarga con verificación de integridad: el archivo debe coincidir con el SHA-256 registrado. */
  async file(id: string, actor: Actor, employeeId?: string) {
    const c = await this.prisma.issuedCertificate.findUnique({ where: { id } });
    if (!c || (employeeId && c.employeeId !== employeeId)) throw new NotFoundException('Certificado no encontrado');
    if (!employeeId) await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, c.legalEntityId);
    const v = await this.prisma.employeeDocumentVersion.findUniqueOrThrow({ where: { id: c.versionId } });
    const buffer = readStoredFile(v.storageKey);
    if (sha256Of(buffer) !== c.sha256 || v.sha256 !== c.sha256) {
      await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: c.employeeId, legalEntityId: c.legalEntityId, eventType: 'CERTIFICADO_INTEGRIDAD_FALLIDA', entity: 'cert_emitido', entityId: id, result: 'ERROR' });
      throw new ConflictException('El archivo del certificado no coincide con su huella registrada: se informó a la administración');
    }
    await this.audit.record({ channel: actor.channel, actorUserId: actor.userId, actorEmail: actor.email, employeeId: c.employeeId, legalEntityId: c.legalEntityId, eventType: 'CERTIFICADO_DESCARGADO', entity: 'cert_emitido', entityId: id, documentId: c.documentId });
    return { buffer, fileName: `${c.status === 'ANULADO' ? 'ANULADO_' : ''}${c.number}.pdf` };
  }

  async annul(id: string, reason: string, actor: Actor) {
    const text = (reason ?? '').trim();
    if (text.length < 5) throw new BadRequestException('Indica el motivo de la anulación');
    const c = await this.prisma.issuedCertificate.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Certificado no encontrado');
    await this.gd.assertScope({ userId: actor.userId, role: actor.role ?? 'EMPLOYEE' } as never, c.legalEntityId);
    if (c.status === 'ANULADO') throw new ConflictException('El certificado ya está anulado');
    if (c.issuedByUserId === actor.userId && actor.employeeId === c.employeeId) throw new ForbiddenException('No puedes anular tu propio certificado');
    await this.prisma.issuedCertificate.update({ where: { id }, data: { status: 'ANULADO', annulledAt: new Date(), annulledBy: actor.email, annulReason: text } });
    await this.gd.annul(c.documentId, `Certificado ${c.number} anulado: ${text}`, null, actor.email);
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, employeeId: c.employeeId, legalEntityId: c.legalEntityId, eventType: 'CERTIFICADO_ANULADO', entity: 'cert_emitido', entityId: id, before: { status: 'EMITIDO' }, after: { status: 'ANULADO' }, documentId: c.documentId, detail: { motivo: text } });
    return { annulled: true };
  }

  /**
   * Verificación pública limitada: confirma autenticidad y estado sin revelar rentas ni datos
   * personales (solo iniciales del titular). Permite comparar la huella SHA-256 del archivo.
   */
  async verify(codeRaw: string, sha256?: string) {
    const code = normalizeCode(codeRaw);
    const c = /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(code) ? await this.prisma.issuedCertificate.findUnique({ where: { verificationCode: code } }) : null;
    await this.audit.record({ channel: 'PUBLICO', eventType: 'CERTIFICADO_VERIFICACION', entity: 'cert_emitido', entityId: c?.id ?? null, result: c ? 'OK' : 'RECHAZADO', detail: { encontrado: !!c } });
    if (!c) return { found: false, message: 'No existe un certificado con ese código de verificación.' };
    const [type, le, emp] = await Promise.all([
      this.prisma.certificateType.findUnique({ where: { code: c.typeCode }, select: { name: true } }),
      this.prisma.legalEntity.findUnique({ where: { id: c.legalEntityId }, select: { name: true, legalName: true } }),
      this.prisma.employee.findUnique({ where: { id: c.employeeId }, select: { firstName: true, lastName: true, secondLastName: true } }),
    ]);
    const initials = emp ? [emp.firstName, emp.lastName, emp.secondLastName].filter(Boolean).map((n) => `${n!.trim()[0]?.toUpperCase()}.`).join(' ') : null;
    const shaGiven = sha256 ? String(sha256).trim().toLowerCase() : null;
    return {
      found: true, valid: c.status === 'EMITIDO', status: c.status, number: c.number, type: type?.name ?? c.typeCode, issuedAt: c.issuedAt,
      issuer: le?.legalName ?? le?.name ?? null, holderInitials: initials, sha256: c.sha256,
      shaMatches: shaGiven ? shaGiven === c.sha256 : null,
      message: c.status === 'EMITIDO' ? 'Certificado auténtico emitido por GPR.' : 'Este certificado fue ANULADO por el empleador y no es válido.',
    };
  }

  /** Antigüedad en días (para el resumen del portal). */
  static daysBetween(a: Day, b: Day) { return diffDays(a, b); }
}
