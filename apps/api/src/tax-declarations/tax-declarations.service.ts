import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { hasEffectivePermission } from '../common/security/approval-permissions.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { TwoLevelApprovalService, type TwoLevelSubject } from '../common/two-level/two-level.service.js';
import { renderFile, specErrors, type LayoutSpec, type Values } from '../common/file-layout/file-layout.js';
import { consolidate, employeeTotals, factorErrors, hasErrors, validateEmployee, type MonthRow, type Validation } from './tax-rules.js';
import { todayCivil } from '../common/time/time.js';

const P = { manage: 'payroll.tax.manage', publish: 'payroll.tax.design.publish', review: 'payroll.tax.review', approve: 'payroll.tax.approve', issue: 'payroll.tax.issue' };
const ENTITY = 'TaxDeclaration';
const HONORARIOS = 'La DJ 1879 y el Certificado N.º 1 no se emiten hasta contar con las especificaciones oficiales. Los datos de apoyo por RUN y mes están en Honorarios.';
type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
type Decl = Prisma.TaxDeclarationGetPayload<{ include: { details: true } }>;
const ref = (u: AuthenticatedUser) => ({ userId: u.userId, email: u.email, employeeId: u.employeeId });

/** Declaraciones juradas anuales y certificados. Prepara, valida, aprueba y emite archivos; no transmite al SII. */
@Injectable()
export class TaxDeclarationsService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentityService, private readonly scope: EmployerScopeService, private readonly approvals: TwoLevelApprovalService) {}

  private require(u: AuthenticatedUser, code: string) { if (!hasEffectivePermission(u, code)) throw new ForbiddenException(`Requiere el permiso ${code}`); }

  // ── Diseños y factores ───────────────────────────────────────────────────
  designs(formType?: string) { return this.prisma.taxDesign.findMany({ where: formType ? { formType } : {}, orderBy: [{ taxYear: 'desc' }, { version: 'desc' }] }); }

  async saveDesign(dto: { formType: string; taxYear: number; spec: LayoutSpec; technicalSource?: string }, u: AuthenticatedUser) {
    this.require(u, P.manage);
    const errors = specErrors(dto.spec);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const last = await this.prisma.taxDesign.findFirst({ where: { formType: dto.formType, taxYear: dto.taxYear }, orderBy: { version: 'desc' } });
    const data = { spec: dto.spec as unknown as Prisma.InputJsonValue, technicalSource: dto.technicalSource?.trim() || null, createdBy: u.email };
    if (last?.status === 'BORRADOR') return this.prisma.taxDesign.update({ where: { id: last.id }, data });
    return this.prisma.taxDesign.create({ data: { id: randomUUID(), formType: dto.formType, taxYear: dto.taxYear, version: (last?.version ?? 0) + 1, ...data } });
  }

  async publishDesign(id: string, u: AuthenticatedUser) {
    this.require(u, P.publish);
    const d = await this.prisma.taxDesign.findUnique({ where: { id } });
    if (!d || d.status !== 'BORRADOR') throw new ConflictException('Solo se publica un borrador');
    if (!d.technicalSource) throw new BadRequestException('Indique la fuente oficial del formato o la especificación del proveedor');
    if (await this.identity.same(ref(u), { email: d.createdBy })) throw new ForbiddenException('Segregación de funciones: publica una persona distinta de quien configuró el diseño');
    return this.prisma.$transaction(async (tx) => {
      await tx.taxDesign.updateMany({ where: { formType: d.formType, taxYear: d.taxYear, status: 'VIGENTE' }, data: { status: 'RETIRADA' } });
      return tx.taxDesign.update({ where: { id }, data: { status: 'VIGENTE', publishedBy: u.email, publishedAt: new Date() } });
    });
  }

  factors(taxYear: number) { return this.prisma.taxFactor.findMany({ where: { taxYear }, orderBy: { month: 'asc' } }); }

  async loadFactors(dto: { taxYear: number; source: string; factors: Array<{ month: number; factor: string }> }, u: AuthenticatedUser) {
    this.require(u, P.manage);
    if ((dto.source ?? '').trim().length < 5) throw new BadRequestException('Indique la fuente oficial de los factores');
    await this.prisma.taxFactor.createMany({ data: dto.factors.map((f) => ({ taxYear: dto.taxYear, month: f.month, factor: D(f.factor), source: dto.source.trim(), createdBy: u.email })), skipDuplicates: true });
    return this.factors(dto.taxYear);
  }

  // ── Consolidación ────────────────────────────────────────────────────────
  private async build(legalEntityId: string, taxYear: number) {
    const year = taxYear - 1;
    const processes = await this.prisma.payrollProcess.findMany({ where: { legalEntityId, payrollPeriod: { year } }, select: { id: true, type: true, status: true, correctionNumber: true, payrollPeriod: { select: { month: true } } } });
    const closed = processes.filter((p) => p.status === 'CLOSED').map((p) => p.id);
    const validations: Validation[] = [];
    for (const p of processes.filter((x) => !['CLOSED', 'CANCELLED'].includes(x.status))) validations.push({ severity: 'ERROR', code: 'PROCESO_ABIERTO', message: `Mes ${p.payrollPeriod.month}: ${p.type === 'REGULAR' ? 'nómina regular' : `corrección N° ${p.correctionNumber}`} sin cerrar` });
    const months = new Set(processes.filter((p) => p.type === 'REGULAR' && p.status === 'CLOSED').map((p) => p.payrollPeriod.month));
    const absent = Array.from({ length: 12 }, (_x, i) => i + 1).filter((m) => !months.has(m));
    if (absent.length) validations.push({ severity: 'ADVERTENCIA', code: 'MESES_SIN_NOMINA', message: `Meses sin nómina regular cerrada: ${absent.join(', ')}` });
    const results = await this.prisma.payrollResult.findMany({ where: { processId: { in: closed }, isCurrent: true, status: 'FINAL' }, select: { id: true, employeeId: true, totalTaxable: true, nonTaxableEarnings: true, payrollPeriod: { select: { month: true } }, details: { where: { conceptCode: 'IMPUESTO_UNICO' }, select: { amount: true } } }, orderBy: { id: 'asc' } });
    const factorRows = await this.factors(taxYear);
    validations.push(...factorErrors(factorRows.map((f) => f.month)));
    const byEmployee = consolidate(results.map((r) => ({ employeeId: r.employeeId, month: r.payrollPeriod.month, tributable: r.totalTaxable, noGravado: r.nonTaxableEarnings, impuesto: r.details.reduce((s, d) => s.plus(d.amount), D(0)) })), new Map(factorRows.map((f) => [f.month, f.factor])));
    const employees = await this.prisma.employee.findMany({ where: { id: { in: [...byEmployee.keys()] } }, select: { id: true, rut: true, firstName: true, lastName: true } });
    const details = employees.sort((a, b) => a.id.localeCompare(b.id)).map((e) => { const months = byEmployee.get(e.id)!, name = `${e.firstName} ${e.lastName}`.trim(); validations.push(...validateEmployee({ rut: e.rut ?? '', name }, months)); return { employeeId: e.id, rut: e.rut ?? '', fullName: name, months, totals: employeeTotals(months) }; });
    const s = (k: 'tributable' | 'impuesto' | 'tributableActualizado' | 'impuestoActualizado') => details.reduce((t, d) => t.plus(d.totals[k]), D(0)).toFixed(0);
    const totals = { casos: details.length, tributable: s('tributable'), impuesto: s('impuesto'), tributableActualizado: s('tributableActualizado'), impuestoActualizado: s('impuestoActualizado') };
    const sourceHash = createHash('sha256').update(JSON.stringify(details.map((d) => [d.employeeId, d.months]))).digest('hex');
    return { details, totals, validations, sourceHash };
  }

  private async vigente(formType: string, taxYear: number) {
    const d = await this.prisma.taxDesign.findFirst({ where: { formType, taxYear, status: 'VIGENTE' } });
    if (!d) throw new ConflictException(`No hay un diseño vigente de la DJ ${formType} para el año tributario ${taxYear}`);
    return d;
  }

  private async insert(dto: { formType: string; taxYear: number; legalEntityId: string; rectifiesId?: string }, u: AuthenticatedUser) {
    const design = await this.vigente(dto.formType, dto.taxYear);
    const b = await this.build(dto.legalEntityId, dto.taxYear);
    const id = randomUUID();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.taxDeclaration.create({ data: { id, formType: dto.formType, taxYear: dto.taxYear, legalEntityId: dto.legalEntityId, designId: design.id, kind: dto.rectifiesId ? 'RECTIFICATORIA' : 'ORIGINAL', rectifiesId: dto.rectifiesId ?? null, totals: b.totals, validations: b.validations as unknown as Prisma.InputJsonValue, sourceHash: b.sourceHash, createdBy: u.email, createdByUserId: u.userId } });
        await tx.taxDetail.createMany({ data: b.details.map((d) => ({ id: randomUUID(), declarationId: id, ...d, months: d.months as unknown as Prisma.InputJsonValue })) });
        await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: dto.rectifiesId ? 'RECTIFICAR' : 'CREAR', after: b.totals, performedBy: u.email });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException('Ya existe una declaración vigente para ese formulario, año y empresa');
      throw err;
    }
    return this.state(id, u);
  }

  async create(dto: { formType: string; taxYear: number; legalEntityId: string }, u: AuthenticatedUser) {
    this.require(u, P.manage);
    await this.scope.assert([dto.legalEntityId]);
    if (dto.formType === '1879') throw new ConflictException(HONORARIOS);
    return this.insert(dto, u);
  }

  async rectify(id: string, u: AuthenticatedUser) {
    this.require(u, P.manage);
    const d = await this.load(id);
    if (d.status !== 'EMITIDA') throw new ConflictException('Solo se rectifica una declaración emitida');
    return this.insert({ formType: d.formType, taxYear: d.taxYear, legalEntityId: d.legalEntityId, rectifiesId: id }, u);
  }

  /** Vuelve a consolidar un borrador con los datos actuales. */
  async refresh(id: string, u: AuthenticatedUser) {
    this.require(u, P.manage);
    const d = await this.load(id);
    if (d.status !== 'BORRADOR') throw new ConflictException('Solo se actualiza un borrador');
    const b = await this.build(d.legalEntityId, d.taxYear);
    await this.prisma.$transaction(async (tx) => {
      await tx.taxDetail.deleteMany({ where: { declarationId: id } });
      await tx.taxDetail.createMany({ data: b.details.map((x) => ({ id: randomUUID(), declarationId: id, ...x, months: x.months as unknown as Prisma.InputJsonValue })) });
      await tx.taxDeclaration.update({ where: { id }, data: { totals: b.totals, validations: b.validations as unknown as Prisma.InputJsonValue, sourceHash: b.sourceHash } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'ACTUALIZAR', after: b.totals, performedBy: u.email });
    });
    return this.state(id, u);
  }

  // ── Consulta y aprobación ────────────────────────────────────────────────
  private async load(id: string): Promise<Decl> {
    const d = await this.prisma.taxDeclaration.findUnique({ where: { id }, include: { details: { orderBy: { fullName: 'asc' } } } });
    if (!d) throw new NotFoundException('Declaración no encontrada');
    await this.scope.assert([d.legalEntityId]);
    return d;
  }

  async list() {
    return this.prisma.taxDeclaration.findMany({ where: await this.scope.where('legalEntityId'), orderBy: { number: 'desc' }, take: 200, omit: { fileContent: true } });
  }

  private subject(d: Decl, level: 1 | 2): TwoLevelSubject {
    return { type: 'DECLARACION', id: d.id, cycle: d.cycle, level, permission: level === 1 ? P.review : P.approve, requesters: [{ userId: d.createdByUserId, email: d.createdBy }], employeeIds: d.details.map((x) => x.employeeId) };
  }

  async state(id: string, u: AuthenticatedUser) {
    const d = await this.load(id);
    const [approvals, certificates, audit, current] = await Promise.all([
      this.approvals.history('DECLARACION', id), this.prisma.taxCertificate.findMany({ where: { declarationId: id }, select: { id: true, folio: true, detailId: true, certificate: true, sha256: true, issuedAt: true } }),
      this.prisma.maintainerAudit.findMany({ where: { entity: ENTITY, entityId: id }, orderBy: { performedAt: 'asc' } }), this.build(d.legalEntityId, d.taxYear),
    ]);
    const level = d.status === 'PENDIENTE_N1' ? 1 : d.status === 'PENDIENTE_N2' ? 2 : null;
    const decideReasons = level ? await this.approvals.reasons(this.subject(d, level), u) : ['No está pendiente de aprobación'];
    const { fileContent: _x, ...head } = d;
    return { ...head, approvals, certificates, audit, outdated: current.sourceHash !== d.sourceHash, currentValidations: current.validations,
      can: { refresh: d.status === 'BORRADOR' && hasEffectivePermission(u, P.manage), submit: d.status === 'BORRADOR' && !hasErrors(d.validations as unknown as Validation[]) && hasEffectivePermission(u, P.manage), decide: !decideReasons.length, decideReasons, issue: d.status === 'APROBADA' && hasEffectivePermission(u, P.issue), rectify: d.status === 'EMITIDA' && hasEffectivePermission(u, P.manage), download: !!d.fileHash && hasEffectivePermission(u, P.issue) } };
  }

  async submit(id: string, u: AuthenticatedUser) {
    this.require(u, P.manage);
    const d = await this.load(id);
    if (d.status !== 'BORRADOR') throw new ConflictException('Solo se envía un borrador');
    const b = await this.build(d.legalEntityId, d.taxYear);
    if (b.sourceHash !== d.sourceHash) throw new ConflictException('Los datos cambiaron: actualice el borrador');
    if (hasErrors(b.validations)) throw new ConflictException(`La declaración tiene errores: ${b.validations.filter((v) => v.severity === 'ERROR').map((v) => v.message).slice(0, 8).join('; ')}`);
    await this.prisma.$transaction(async (tx) => { await tx.taxDeclaration.update({ where: { id }, data: { status: 'PENDIENTE_N1' } }); await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'ENVIAR', performedBy: u.email }); });
    return this.state(id, u);
  }

  async decide(id: string, dto: { decision: 'APROBAR' | 'RECHAZAR'; comment?: string }, u: AuthenticatedUser) {
    const d = await this.load(id);
    if (d.status !== 'PENDIENTE_N1' && d.status !== 'PENDIENTE_N2') throw new ConflictException('No está pendiente de aprobación');
    const level = d.status === 'PENDIENTE_N1' ? 1 : 2;
    const s = this.subject(d, level);
    await this.approvals.assert(s, u, dto.decision, dto.comment);
    await this.prisma.$transaction(async (tx) => {
      await this.approvals.record(tx, s, u, dto.decision, dto.comment);
      await tx.taxDeclaration.update({ where: { id }, data: { status: dto.decision === 'RECHAZAR' ? 'RECHAZADA' : level === 1 ? 'PENDIENTE_N2' : 'APROBADA' } });
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: `${dto.decision}_N${level}`, reason: dto.comment ?? null, performedBy: u.email });
    });
    return this.state(id, u);
  }

  /** Emite el archivo técnico y los certificados con folio. No lo envía a ninguna parte. */
  async issue(id: string, u: AuthenticatedUser) {
    this.require(u, P.issue);
    const d = await this.load(id);
    if (d.status !== 'APROBADA') throw new ConflictException('Solo se emite una declaración aprobada');
    const b = await this.build(d.legalEntityId, d.taxYear);
    if (b.sourceHash !== d.sourceHash) throw new ConflictException('Los datos cambiaron después de la aprobación: anule y prepare una nueva');
    const [design, entity] = await Promise.all([this.prisma.taxDesign.findUniqueOrThrow({ where: { id: d.designId } }), this.prisma.legalEntity.findUniqueOrThrow({ where: { id: d.legalEntityId } })]);
    const totals = d.totals as Record<string, string | number>;
    const rows: Values[] = d.details.map((x, i) => { const t = x.totals as Record<string, string>; const byMonth = Object.fromEntries((x.months as unknown as MonthRow[]).flatMap((m) => [[`tributable${m.month}`, m.tributable], [`impuesto${m.month}`, m.impuesto], [`actualizado${m.month}`, m.tributableActualizado]])); return { numero: i + 1, rut: x.rut, nombre: x.fullName, ...t, ...byMonth }; });
    const r = renderFile(design.spec as unknown as LayoutSpec, { anio: d.taxYear, empresaRut: entity.rut, empresa: entity.name, tipo: d.kind, fecha: todayCivil(), ...totals }, rows);
    if (r.errors.length) throw new ConflictException(`El archivo no cumple el diseño: ${r.errors.slice(0, 10).join('; ')}`);
    const fileHash = createHash('sha256').update(r.content).digest('hex');
    await this.prisma.$transaction(async (tx) => {
      await tx.taxDeclaration.update({ where: { id }, data: { status: 'EMITIDA', fileName: r.fileName, fileHash, fileContent: new Uint8Array(r.content), issuedBy: u.email, issuedAt: new Date() } });
      if (d.rectifiesId) await tx.taxDeclaration.update({ where: { id: d.rectifiesId }, data: { status: 'RECTIFICADA' } });
      if (d.formType === '1887') for (const x of d.details) {
        const content = { certificado: '6', anioTributario: d.taxYear, empleador: { nombre: entity.name, rut: entity.rut }, trabajador: { nombre: x.fullName, rut: x.rut }, meses: x.months, totales: x.totals, declaracion: d.number, tipo: d.kind };
        await tx.taxCertificate.create({ data: { id: randomUUID(), declarationId: id, detailId: x.id, certificate: '6', content: content as unknown as Prisma.InputJsonValue, sha256: createHash('sha256').update(JSON.stringify(content)).digest('hex'), issuedBy: u.email } });
      }
      await recordMaintainerAudit(tx, { entity: ENTITY, entityId: id, action: 'EMITIR', after: { archivo: r.fileName, hash: fileHash, certificados: d.details.length }, performedBy: u.email });
    });
    return this.state(id, u);
  }

  async download(id: string, u: AuthenticatedUser) {
    this.require(u, P.issue);
    const d = await this.prisma.taxDeclaration.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Declaración no encontrada');
    await this.scope.assert([d.legalEntityId]);
    if (!d.fileContent) throw new ConflictException('La declaración aún no tiene archivo');
    await recordMaintainerAudit(this.prisma, { entity: ENTITY, entityId: id, action: 'DESCARGAR', after: { hash: d.fileHash }, performedBy: u.email });
    return { fileName: d.fileName, hash: d.fileHash, base64: Buffer.from(d.fileContent).toString('base64') };
  }

  async certificate(id: string, u: AuthenticatedUser) {
    const c = await this.prisma.taxCertificate.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Certificado no encontrado');
    await this.load(c.declarationId);
    this.require(u, P.issue);
    return c;
  }
}
