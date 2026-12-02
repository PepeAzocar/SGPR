import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LegalParameterResolverService } from '../legal-parameters/legal-parameter-resolver.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { readSheet } from '../common/utils/xlsx-reader.js';
import { workbook, type Cell } from '../common/utils/xlsx.js';
import { checkRut } from '../common/validators/rut.util.js';
import { openFile, saveFile } from '../medical-leaves/private-storage.js';
import {
  FIELDS, ISSUE_LABELS, mapRows, modeFromAffiliation, passiveCalculation, paymentBreakdown, paymentSourceError, requiredAccreditations, sourceConflict, tramoPeriodFor, validateRecords,
  type CausanteAttributes, type PaymentMode,
  type ImportedRecord, type Layout, type TemplateColumns, type Tramos, type ValidationContext,
} from './rules.js';
import type { CaseUpdateDto, CompensationDto, DirectPaymentDto, ImportDto, PeriodQuery, PrepareRowDto, RowQuery, TemplateDto } from './dto.js';
import { todayCivil } from '../common/time/time.js';

const D = Prisma.Decimal;
const MAX_XLSX_BYTES = 20 * 1024 * 1024;
const PAGE = 200;
const AF_CONCEPTS = ['ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA'];
const n = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const monthStart = (p: string) => new Date(`${p}-01T00:00:00.000Z`);
const monthEnd = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0));
const dk = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const day = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const periodsBetween = (from: string, to: string) => { const out: string[] = []; for (let y = +from.slice(0, 4), m = +from.slice(5, 7); `${y}-${String(m).padStart(2, '0')}` <= to; m === 12 ? (y++, (m = 1)) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`); return out; };
const nameOf = (e: { firstName: string; lastName: string; secondLastName: string | null }) => [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ');

type Tx = Prisma.TransactionClient;
type RowWithBatch = Prisma.FamilyAllowanceImportRowGetPayload<{ include: { batch: true } }>;

/**
 * Asignación Familiar (ASF-02): importación masiva normalizada (af_importacion_lote / _detalle),
 * instancia temporal de validación, aprobación hacia pagos oficiales (af_pago_autorizado, con mes y
 * retroactivo separados y af_pago_retroactivo_detalle), integración a remuneraciones por la Clase de
 * Datos AFA (outbox → integración → CORE-ANTECEDENTES), cálculo GPR pasivo, conciliación persistida
 * (af_conciliacion), casos (af_caso_revision), control del empleador y reportes.
 */
@Injectable()
export class FamilyAllowanceService {
  constructor(private prisma: PrismaService, private legal: LegalParameterResolverService, private outbox: IntegrationOutboxService) {}

  /** El pago aprobado (o su anulación) alimenta la Clase AFA del colaborador para el mes de pago. */
  private emit(tx: Tx, p: { id: string; employeeId: string; payPeriod: string }, operation: 'CREATE' | 'CANCEL') {
    return this.outbox.record(tx, { aggregateId: p.employeeId, sourceType: 'FAMILY_ALLOWANCE', sourceTable: 'af_pago_autorizado', sourceId: p.id, operation, effectiveFrom: monthStart(p.payPeriod), effectiveTo: monthEnd(p.payPeriod), version: `${operation}:${p.id}` });
  }

  // ---------------------------------------------------------------- plantillas
  templates() { return this.prisma.familyAllowanceTemplate.findMany({ orderBy: { code: 'asc' } }); }

  async saveTemplate(dto: TemplateDto, user: string) {
    const bad = Object.keys(dto.columns).filter((k) => !(FIELDS as readonly string[]).includes(k));
    if (bad.length) throw new BadRequestException(`Campos desconocidos en la plantilla: ${bad.join(', ')} (válidos: ${FIELDS.join(', ')})`);
    if (!dto.columns.employeeRun || !(dto.columns.totalAmount || dto.columns.monthAmount || dto.columns.retroAmount)) throw new BadRequestException('La plantilla debe indicar al menos la columna del RUN del colaborador y una de monto (total, del mes o retroactivo)');
    if (dto.layout === 'DETALLE' && !dto.columns.chargeRun) throw new BadRequestException('Una plantilla de detalle debe indicar la columna del RUN del causante (chargeRun)');
    const data = { name: dto.name, layout: dto.layout, sheet: dto.sheet ?? 1, headerRow: dto.headerRow ?? 1, columns: dto.columns as Prisma.InputJsonValue, isActive: dto.isActive ?? true };
    return this.prisma.familyAllowanceTemplate.upsert({ where: { code: dto.code }, create: { code: dto.code, ...data, createdBy: user }, update: data });
  }

  // ------------------------------------------------------- contexto de validación
  private async context(records: ImportedRecord[], layout: Layout, batchPayPeriod: string, employerRut: string | null, excludeBatchId?: string, excludeRowId?: string): Promise<ValidationContext> {
    const runs = [...new Set(records.map((r) => r.employeeRun && checkRut(r.employeeRun)).filter((c): c is { valid: true; normalized: string; body: string; dv: string } => !!c && c.valid).map((c) => c.normalized))];
    const emps = runs.length ? await this.prisma.employee.findMany({ where: { rut: { in: runs } }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } }) : [];
    const ids = emps.map((e) => e.id);
    const [contracts, members, leaves, closed, paidOrigins] = await Promise.all([
      ids.length ? this.prisma.contract.findMany({ where: { employeeId: { in: ids } }, select: { employeeId: true, startDate: true, endDate: true, staffCategoryId: true } }) : [],
      ids.length ? this.prisma.familyMember.findMany({ where: { employeeId: { in: ids } }, select: { employeeId: true, run: true, recognitions: { select: { status: true, valuationType: true, rightFrom: true, rightTo: true, paymentAuthorized: true } } } }) : [],
      ids.length ? this.prisma.medicalLeave.findMany({ where: { employeeId: { in: ids }, adminStatus: { notIn: ['ANULADA', 'RECHAZADA'] } }, select: { employeeId: true, startDate: true, endDate: true } }) : [],
      this.prisma.payrollProcess.findMany({ where: { type: 'REGULAR', status: 'CLOSED' }, select: { payrollPeriod: { select: { code: true } } } }),
      ids.length ? this.prisma.familyAllowancePayment.findMany({ where: { employeeId: { in: ids }, status: 'APROBADO' }, select: { employeeId: true, originPeriod: true } }) : [],
    ]);
    const group = <T extends { employeeId: string }>(xs: T[]) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(x.employeeId, [...(m.get(x.employeeId) ?? []), x]); return m; };
    const periods = [...new Set(records.flatMap((r) => [r.originPeriod, r.payPeriod, batchPayPeriod]).filter((p): p is string => !!p))];
    const fullMonthLeaves = new Set<string>();
    for (const l of leaves) for (const p of periods) if (l.startDate <= monthStart(p) && l.endDate >= monthEnd(p)) fullMonthLeaves.add(`${l.employeeId}|${p}`);
    const ctx: ValidationContext = {
      layout, batchPayPeriod, employerRut,
      employeesByRun: new Map(emps.map((e) => [e.rut!, { id: e.id, name: nameOf(e) }])),
      contracts: new Map([...group(contracts)].map(([k, v]) => [k, v.map((c) => ({ from: dk(c.startDate)!, to: dk(c.endDate), staffCategoryId: c.staffCategoryId }))])),
      recognitions: new Map([...group(members)].map(([k, v]) => [k, v.flatMap((m) => m.recognitions.map((r) => ({ run: m.run, status: r.status, valuationType: r.valuationType, rightFrom: dk(r.rightFrom)!, rightTo: dk(r.rightTo), paymentAuthorized: r.paymentAuthorized })))])),
      withFamily: new Set(members.map((m) => m.employeeId)),
      paidKeys: new Set(), pendingKeys: new Set(), fullMonthLeaves,
      paidOrigins: new Set(paidOrigins.map((p) => `${p.employeeId}|${p.originPeriod}`)),
      closedPayPeriods: new Set(closed.map((c) => c.payrollPeriod.code!).filter(Boolean)),
    };
    const keys = [...new Set(validateRecords(records, ctx).map((r) => r.dedupKey).filter((k): k is string => !!k))];
    if (keys.length) {
      const [paid, pending] = await Promise.all([
        this.prisma.familyAllowancePayment.findMany({ where: { dedupKey: { in: keys }, status: 'APROBADO' }, select: { dedupKey: true } }),
        this.prisma.familyAllowanceImportRow.findMany({ where: { dedupKey: { in: keys }, approvalStatus: 'PENDIENTE', classification: { not: 'RECHAZADO' }, ...(excludeBatchId ? { batchId: { not: excludeBatchId } } : {}), ...(excludeRowId ? { id: { not: excludeRowId } } : {}) }, select: { dedupKey: true } }),
      ]);
      paid.forEach((p) => ctx.paidKeys.add(p.dedupKey));
      pending.forEach((p) => ctx.pendingKeys.add(p.dedupKey!));
    }
    return ctx;
  }

  // ------------------------------------------------------------- importación
  async importFile(file: { originalname: string; size: number; buffer: Buffer } | undefined, dto: ImportDto, user: string) {
    if (!file?.buffer?.length) throw new BadRequestException('Adjunte el archivo Excel (.xlsx) de la entidad');
    if (file.size > MAX_XLSX_BYTES) throw new BadRequestException('El archivo supera el máximo de 20 MB');
    if (!file.originalname.toLowerCase().endsWith('.xlsx') || file.buffer.readUInt32LE(0) !== 0x04034b50) throw new BadRequestException('El archivo debe ser un Excel .xlsx (se verifica su contenido)');
    const template = await this.prisma.familyAllowanceTemplate.findUnique({ where: { id: dto.templateId } });
    if (!template || !template.isActive) throw new BadRequestException('Plantilla de importación inexistente o inactiva');
    // RUT del empleador del lote: informado o el de la entidad legal; deben coincidir.
    let employerRut: string | null = null;
    if (dto.employerRut) { const c = checkRut(dto.employerRut); if (!c.valid) throw new BadRequestException(`RUT del empleador ${dto.employerRut} inválido`); employerRut = c.normalized; }
    if (dto.legalEntityId) {
      const le = await this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId }, select: { rut: true } });
      if (!le) throw new BadRequestException('Empleador inexistente');
      const leRut = le.rut && checkRut(le.rut).valid ? (checkRut(le.rut) as { normalized: string }).normalized : null;
      if (employerRut && leRut && leRut !== employerRut) throw new BadRequestException(`El RUT del empleador ${employerRut} no corresponde al empleador seleccionado (${leRut})`);
      employerRut = employerRut ?? leRut;
    }
    let entityName = dto.entityName ?? null;
    if (dto.ccafId) { const c = await this.prisma.ccaf.findUnique({ where: { id: dto.ccafId } }); if (!c) throw new BadRequestException('Caja de Compensación inexistente'); entityName = entityName ?? c.tradeName ?? c.legalName; }
    let sheet;
    try { sheet = readSheet(file.buffer, template.sheet); } catch (e) { throw new BadRequestException(`No se pudo leer el Excel: ${(e as Error).message}`); }
    const { records, missing, headers } = mapRows(sheet.rows, template.headerRow, template.columns as TemplateColumns);
    if (missing.length) throw new BadRequestException(`El archivo no tiene las columnas obligatorias de la plantilla ${template.code}: ${missing.join(', ')}. Encabezados encontrados: ${headers.filter(Boolean).join(', ')}`);
    if (!records.length) throw new BadRequestException('El archivo no contiene registros bajo la fila de encabezados');
    const layout = template.layout as Layout;
    const validated = validateRecords(records, await this.context(records, layout, dto.payPeriod, employerRut));
    const sha = createHash('sha256').update(file.buffer).digest('hex');
    const previous = await this.prisma.familyAllowanceImportBatch.findFirst({ where: { fileSha256: sha }, orderBy: { createdAt: 'asc' }, select: { id: true, createdAt: true } });
    const storagePath = saveFile('asignacion-familiar', file.buffer);
    const summary = summarize(validated.map((r) => ({ classification: r.classification, totalAmount: r.totalAmount, monthAmount: r.monthAmount, retroAmount: r.retroAmount, issues: r.issues })));
    const batch = await this.prisma.$transaction(async (tx) => {
      const b = await tx.familyAllowanceImportBatch.create({
        data: { templateId: template.id, legalEntityId: dto.legalEntityId ?? null, ccafId: dto.ccafId ?? null, entityName, employerRut, payPeriod: dto.payPeriod, fileName: file.originalname.slice(0, 255), fileSha256: sha, fileSize: file.size, storagePath, layout, observations: dto.observations ?? null, createdBy: user,
          summary: { ...summary, sheet: sheet.sheetName, repeatedFileOf: previous?.id ?? null } as Prisma.InputJsonValue },
      });
      for (let i = 0; i < validated.length; i += 1000) {
        await tx.familyAllowanceImportRow.createMany({
          data: validated.slice(i, i + 1000).map((r) => ({
            batchId: b.id, rowNumber: r.rowNumber, raw: r.raw as Prisma.InputJsonValue, employeeRun: r.runNormalized ?? r.employeeRun, employeeName: r.employeeName, employeeId: r.employeeId, employerRut: r.employerRut,
            chargeRun: r.chargeRunNormalized ?? r.chargeRun, chargeName: r.chargeName, chargeBirthDate: day(r.chargeBirthDate), causanteTypeCode: r.causanteTypeCode, relationship: r.relationship,
            valuationType: r.valuationType, chargeType: r.valuationType === 'DUPLO' ? 'DOBLE' : r.valuationType, chargeValidFrom: day(r.chargeValidFrom), chargeValidTo: day(r.chargeValidTo),
            chargesCount: r.chargesCount, chargesSimple: r.chargesSimple, chargesDouble: r.chargesDouble, chargesMaternal: r.chargesMaternal, chargesWithoutPay: r.chargesWithoutPay, tramo: r.tramo,
            unitAmount: r.unitAmount, monthAmount: r.monthAmount, retroAmount: r.retroAmount, totalAmount: r.totalAmount, folio: r.folio,
            originPeriod: r.originPeriod, payPeriod: r.payPeriod, movementType: r.movementType, entity: r.entity ?? entityName,
            classification: r.classification, issues: r.issues as unknown as Prisma.InputJsonValue, dedupKey: r.dedupKey,
          })),
        });
      }
      return b;
    }, { timeout: 120000 });
    return { batchId: batch.id, ...summary, repeatedFileOf: previous ? { batchId: previous.id, createdAt: previous.createdAt } : null };
  }

  batches() {
    return this.prisma.familyAllowanceImportBatch.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { template: { select: { code: true, name: true } } } });
  }

  async openOriginal(batchId: string) {
    const b = await this.prisma.familyAllowanceImportBatch.findUnique({ where: { id: batchId } });
    if (!b) throw new NotFoundException('Lote no encontrado');
    return { stream: openFile(b.storagePath), name: b.fileName };
  }

  /** Revisión del lote: resumen por clasificación, inconsistencias y registros filtrados. */
  async review(batchId: string, q: RowQuery) {
    const batch = await this.prisma.familyAllowanceImportBatch.findUnique({ where: { id: batchId }, include: { template: { select: { code: true, name: true } } } });
    if (!batch) throw new NotFoundException('Lote no encontrado');
    const all = await this.prisma.familyAllowanceImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: 'asc' } });
    const summary = summarize(all.map((r) => ({ classification: r.classification, totalAmount: r.totalAmount === null ? null : n(r.totalAmount), monthAmount: r.monthAmount === null ? null : n(r.monthAmount), retroAmount: r.retroAmount === null ? null : n(r.retroAmount), issues: r.issues as never, approvalStatus: r.approvalStatus })));
    const term = q.q?.trim().toUpperCase();
    const filtered = all.filter((r) => (!q.classification || r.classification === q.classification) && (!q.approvalStatus || r.approvalStatus === q.approvalStatus)
      && (!q.issue || (r.issues as Array<{ code: string }>).some((i) => i.code === q.issue))
      && (!term || [r.employeeRun, r.employeeName, r.chargeRun, r.chargeName, r.folio].some((v) => v?.toUpperCase().includes(term))));
    const page = q.page ?? 1;
    return { batch, summary, total: filtered.length, page, pageSize: PAGE, rows: filtered.slice((page - 1) * PAGE, page * PAGE), issueLabels: ISSUE_LABELS };
  }

  async exportReview(batchId: string) {
    const batch = await this.prisma.familyAllowanceImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException('Lote no encontrado');
    const rows = await this.prisma.familyAllowanceImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: 'asc' } });
    const head: Cell[] = ['Fila', 'RUN colaborador', 'Nombre', 'RUN causante', 'Nombre causante', 'Tipo causante', 'Valorización', 'Cargas con pago', 'Sin pago', 'Tramo', 'Valor unitario', 'Monto mes', 'Monto retroactivo', 'Monto total', 'Folio', 'Período origen', 'Período pago', 'Movimiento', 'Estado de validación', 'Aprobación', 'Pagador', 'Inconsistencias'];
    const body: Cell[][] = rows.map((r) => [r.rowNumber, r.employeeRun, r.employeeName, r.chargeRun, r.chargeName, r.causanteTypeCode, r.valuationType, r.chargesCount, r.chargesWithoutPay, r.tramo, r.unitAmount === null ? null : n(r.unitAmount), r.monthAmount === null ? null : n(r.monthAmount), r.retroAmount === null ? null : n(r.retroAmount), r.totalAmount === null ? null : n(r.totalAmount), r.folio, r.originPeriod, r.payPeriod, r.movementType, r.classification, r.approvalStatus, r.payer,
      (r.issues as Array<{ severity: string; message: string }>).map((i) => `[${i.severity}] ${i.message}`).join(' | ')]);
    return { name: `asignacion_familiar_validacion_${batch.payPeriod}_${batch.id.slice(-6)}.xlsx`, body: workbook([{ name: 'Validación', rows: [head, ...body] }]) };
  }

  /** Corrige datos de preparación (sin alterar la fila original) y revalida el registro. */
  async prepareRow(rowId: string, dto: PrepareRowDto, user: string) {
    const row = await this.prisma.familyAllowanceImportRow.findUnique({ where: { id: rowId }, include: { batch: true } });
    if (!row) throw new NotFoundException('Registro no encontrado');
    if (row.approvalStatus !== 'PENDIENTE') throw new ConflictException('Solo se corrige un registro pendiente');
    const prev = (row.prepared ?? {}) as Record<string, unknown>;
    const { reason, ...changes } = dto;
    const prepared = { ...prev, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)), _log: [...((prev._log as unknown[]) ?? []), { at: new Date().toISOString(), by: user, reason, changes }] };
    const rec = this.recordOf(row, prepared);
    const ctx = await this.context([rec], row.batch.layout as Layout, row.batch.payPeriod, row.batch.employerRut, undefined, row.id);
    const [v] = validateRecords([rec], ctx);
    return this.prisma.familyAllowanceImportRow.update({
      where: { id: rowId },
      data: { prepared: prepared as Prisma.InputJsonValue, employeeRun: v.runNormalized ?? v.employeeRun, employeeId: v.employeeId, valuationType: v.valuationType, chargeType: v.valuationType === 'DUPLO' ? 'DOBLE' : v.valuationType, chargesCount: v.chargesCount, originPeriod: v.originPeriod, payPeriod: v.payPeriod, movementType: v.movementType, monthAmount: v.monthAmount, retroAmount: v.retroAmount, totalAmount: v.totalAmount, classification: v.classification, issues: v.issues as unknown as Prisma.InputJsonValue, dedupKey: v.dedupKey, updatedBy: user },
    });
  }

  private recordOf(r: RowWithBatch, prepared: Record<string, unknown> = (r.prepared ?? {}) as Record<string, unknown>): ImportedRecord {
    const p = (k: string) => prepared[k] as never;
    const num = (d: Prisma.Decimal | null) => (d === null ? null : n(d));
    return {
      rowNumber: r.rowNumber, raw: r.raw as never, employeeRun: p('employeeRun') ?? r.employeeRun, employeeName: r.employeeName, employerRut: r.employerRut,
      chargeRun: r.chargeRun, chargeName: r.chargeName, causanteTypeCode: r.causanteTypeCode, chargeBirthDate: dk(r.chargeBirthDate), relationship: r.relationship,
      valuationType: p('valuationType') ?? r.valuationType, chargeValidFrom: dk(r.chargeValidFrom), chargeValidTo: dk(r.chargeValidTo),
      chargesCount: p('chargesCount') ?? r.chargesCount, chargesSimple: r.chargesSimple, chargesDouble: r.chargesDouble, chargesMaternal: r.chargesMaternal, chargesWithoutPay: r.chargesWithoutPay,
      // El monto oficial del archivo nunca se corrige: se revalida el original.
      tramo: r.tramo, unitAmount: num(r.unitAmount), monthAmount: rawAmount(r, 'monthAmount'), retroAmount: rawAmount(r, 'retroAmount'), totalAmount: rawAmount(r, 'totalAmount'), folio: r.folio,
      originPeriod: p('originPeriod') ?? r.originPeriod, payPeriod: p('payPeriod') ?? r.payPeriod, movementType: p('movementType') ?? r.movementType, entity: r.entity, parseIssues: [],
    };
  }

  // ---------------------------------------------------------------- aprobación
  /** Configuración de la fuente de pago del empleador en el período: su afiliación CCAF vigente al cierre del mes. */
  private async affiliationOf(legalEntityId: string | null, period: string, db: Tx | PrismaService = this.prisma) {
    if (!legalEntityId) return null;
    const at = monthEnd(period);
    return db.legalEntitySocialAffiliation.findFirst({ where: { legalEntityId, kind: 'CCAF', effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }] }, orderBy: { effectiveFrom: 'desc' }, include: { ccaf: { select: { code: true, legalName: true } } } });
  }

  private async modeOf(legalEntityId: string | null, period: string, db: Tx | PrismaService = this.prisma): Promise<PaymentMode> {
    return modeFromAffiliation(await this.affiliationOf(legalEntityId, period, db));
  }

  /** Impide que dos fuentes paguen el mismo mes normal (además del resguardo en la base). */
  private async assertSingleSource(tx: Tx, employeeId: string, originPeriod: string, candidate: { source: string; movementType: string }) {
    const existing = await tx.familyAllowancePayment.findMany({ where: { employeeId, originPeriod, status: 'APROBADO', movementType: 'NORMAL' }, select: { source: true, movementType: true, status: true } });
    const err = sourceConflict(existing, candidate);
    if (err) throw new ConflictException(err);
  }

  private async createPayment(tx: Tx, row: RowWithBatch, user: string, reason: string | null, payer: 'EMPLEADOR' | 'ENTIDAD', authorizationRef: string | null = null) {
    if (!row.employeeId || !row.originPeriod || !row.payPeriod || row.totalAmount === null || !row.dedupKey) throw new BadRequestException(`Fila ${row.rowNumber}: faltan datos para aprobar`);
    const existing = await tx.familyAllowancePayment.findUnique({ where: { dedupKey: row.dedupKey } });
    if (existing && existing.status === 'APROBADO') return null;
    const contract = await tx.contract.findFirst({ where: { employeeId: row.employeeId, startDate: { lte: monthEnd(row.payPeriod) }, OR: [{ endDate: null }, { endDate: { gte: monthStart(row.originPeriod) } }] }, select: { legalEntityId: true }, orderBy: { startDate: 'desc' } });
    const legalEntityId = row.batch.legalEntityId ?? contract?.legalEntityId ?? null;
    const layout = row.batch.layout as Layout;
    const b = paymentBreakdown({ layout, valuationType: row.valuationType, causanteTypeCode: row.causanteTypeCode, chargesCount: row.chargesCount, chargesSimple: row.chargesSimple, chargesDouble: row.chargesDouble, chargesMaternal: row.chargesMaternal, chargesWithoutPay: row.chargesWithoutPay });
    const mode = await this.modeOf(legalEntityId, row.payPeriod, tx);
    const srcErr = paymentSourceError({ mode, path: 'IMPORTACION', movementType: row.movementType ?? 'NORMAL', authorizationRef });
    if (srcErr) throw new BadRequestException(`Fila ${row.rowNumber}: ${srcErr}`);
    const source = row.movementType === 'REGULARIZACION' ? 'REGULARIZACION' : mode === 'CCAF' ? 'CCAF' : 'IPS_DIRECTO';
    await this.assertSingleSource(tx, row.employeeId, row.originPeriod, { source, movementType: row.movementType ?? 'NORMAL' });
    const month = n(row.monthAmount ?? row.totalAmount), retro = n(row.retroAmount);
    const member = layout === 'DETALLE' && row.chargeRun ? await tx.familyMember.findFirst({ where: { employeeId: row.employeeId, run: row.chargeRun }, select: { id: true } }) : null;
    const pay = await tx.familyAllowancePayment.create({
      data: {
        employeeId: row.employeeId, legalEntityId, payPeriod: row.payPeriod, originPeriod: row.originPeriod, movementType: row.movementType,
        source, payer, entity: row.entity, folio: row.folio, tramo: row.tramo,
        chargesCount: b.chargesCount, chargesSimple: b.chargesSimple, chargesDouble: b.chargesDouble, chargesMaternal: b.chargesMaternal, chargesUnknown: b.chargesUnknown, chargesWithoutPay: b.chargesWithoutPay,
        classification: (b.classification ?? Prisma.JsonNull) as Prisma.InputJsonValue, monthAmount: month, retroAmount: retro, amount: row.totalAmount,
        members: layout === 'DETALLE' ? [{ run: row.chargeRun, name: row.chargeName, causanteTypeCode: row.causanteTypeCode, valuationType: row.valuationType, memberId: member?.id ?? null }] : Prisma.JsonNull,
        sourceRowId: row.id, batchId: row.batchId, dedupKey: existing ? `${row.dedupKey}#${row.id}` : row.dedupKey, approvedBy: user, approvalReason: reason, authorizationRef,
      },
    });
    if (retro > 0) {
      const hasBreakdown = row.originPeriod < row.payPeriod;
      // Monto original ya aprobado para el mismo período de origen: el retroactivo es un ajuste que se concilia.
      const prior = hasBreakdown ? await tx.familyAllowancePayment.aggregate({ where: { employeeId: row.employeeId, originPeriod: row.originPeriod, status: 'APROBADO', id: { not: pay.id } }, _sum: { amount: true } }) : null;
      const original = n(prior?._sum.amount);
      await tx.familyAllowanceRetro.create({ data: {
        employeeId: row.employeeId, familyMemberId: member?.id ?? null, originPeriod: hasBreakdown ? row.originPeriod : null, payPeriod: row.payPeriod, authorizedAmount: retro,
        originalAmount: original, adjustmentAmount: retro, isDifference: original > 0, authorizationRef,
        authorizationFolio: row.folio, hasBreakdown, payer, paymentStatus: payer === 'ENTIDAD' ? 'PAGO_ENTIDAD' : 'PENDIENTE', batchId: row.batchId, paymentId: pay.id,
        notes: !hasBreakdown ? 'Retroactivo consolidado sin desglose por período: se conserva el monto oficial; solicitar antecedentes a la entidad'
          : original > 0 ? `Diferencia retroactiva: original ${original} + ajuste ${retro} = ${original + retro} para ${row.originPeriod}` : null,
      } });
      if (original > 0) {
        const key = { employeeId_period_kind: { employeeId: row.employeeId, period: row.originPeriod, kind: 'DIFERENCIA_RETROACTIVA' } };
        const data = { officialAmount: original + retro, approvedAmount: original + retro, paidAmount: original, difference: retro, probableCause: `Regularización autorizada (${authorizationRef ?? row.folio ?? 's/r'}) sobre un período ya pagado: original ${original}, ajuste ${retro}` };
        await tx.familyAllowanceCase.upsert({ where: key, create: { employeeId: row.employeeId, period: row.originPeriod, kind: 'DIFERENCIA_RETROACTIVA', ...data }, update: data });
      }
    }
    await tx.familyAllowanceImportRow.update({ where: { id: row.id }, data: { approvalStatus: 'APROBADO', approvedBy: user, approvedAt: new Date(), approvalReason: reason, paymentId: pay.id, payer } });
    // Solo lo que paga el empleador llega a remuneraciones (Clase AFA).
    if (payer === 'EMPLEADOR') await this.emit(tx, pay, 'CREATE');
    return pay;
  }

  /** Aprobación masiva de los registros VÁLIDOS pendientes (los observados no la impiden). */
  async approveValid(batchId: string, user: string) {
    const rows = await this.prisma.familyAllowanceImportRow.findMany({ where: { batchId, classification: 'VALIDO', approvalStatus: 'PENDIENTE' }, include: { batch: true }, orderBy: { rowNumber: 'asc' } });
    const paid = new Set((await this.prisma.familyAllowancePayment.findMany({ where: { dedupKey: { in: rows.map((r) => r.dedupKey!).filter(Boolean) }, status: 'APROBADO' }, select: { dedupKey: true } })).map((p) => p.dedupKey));
    let approved = 0, amount = 0, skipped = 0;
    // Fuente de pago: solo lo que admite la modalidad del empleador; el resto queda pendiente con su motivo.
    const notApprovable: Array<{ rowNumber: number; reason: string }> = [];
    const modeCache = new Map<string, PaymentMode>();
    const approvable: typeof rows = [];
    for (const r of rows) {
      const pp = r.payPeriod ?? r.batch.payPeriod;
      const le = r.batch.legalEntityId ?? (r.employeeId ? (await this.prisma.contract.findFirst({ where: { employeeId: r.employeeId, startDate: { lte: monthEnd(pp) } }, select: { legalEntityId: true }, orderBy: { startDate: 'desc' } }))?.legalEntityId ?? null : null);
      const k = `${le}|${pp}`;
      if (!modeCache.has(k)) modeCache.set(k, await this.modeOf(le, pp));
      const err = paymentSourceError({ mode: modeCache.get(k)!, path: 'IMPORTACION', movementType: r.movementType ?? 'NORMAL' });
      if (err) notApprovable.push({ rowNumber: r.rowNumber, reason: err }); else approvable.push(r);
    }
    await this.prisma.$transaction(async (tx) => {
      for (const r of approvable) {
        if (paid.has(r.dedupKey!)) { skipped++; continue; }
        const p = await this.createPayment(tx, r, user, null, 'EMPLEADOR');
        if (p) { approved++; amount += n(p.amount); paid.add(r.dedupKey!); } else skipped++;
      }
      const pending = await tx.familyAllowanceImportRow.count({ where: { batchId, approvalStatus: 'PENDIENTE', classification: { not: 'RECHAZADO' } } });
      await tx.familyAllowanceImportBatch.update({ where: { id: batchId }, data: { status: pending ? 'APROBADO_PARCIAL' : 'APROBADO', approvedBy: user, approvedAt: new Date() } });
    }, { timeout: 300000 });
    return { approved, amount, skippedDuplicates: skipped, notApprovable };
  }

  /**
   * Aprobación individual de una excepción OBSERVADA, con motivo. Para un excolaborador el pagador es
   * obligatorio: EMPLEADOR (se imputa en su liquidación o finiquito) o ENTIDAD (la paga la entidad; no se imputa).
   */
  async approveException(rowId: string, reason: string, user: string, payer?: 'EMPLEADOR' | 'ENTIDAD', authorizationRef?: string) {
    if (!reason?.trim()) throw new BadRequestException('La aprobación de una excepción requiere el motivo');
    const row = await this.prisma.familyAllowanceImportRow.findUnique({ where: { id: rowId }, include: { batch: true } });
    if (!row) throw new NotFoundException('Registro no encontrado');
    if (row.approvalStatus !== 'PENDIENTE') throw new ConflictException('El registro ya fue aprobado o excluido');
    if (row.classification === 'RECHAZADO') throw new ConflictException('Un registro RECHAZADO no se aprueba: corrija su preparación (si corresponde) o exclúyalo');
    const former = (row.issues as Array<{ code: string }>).some((i) => i.code === 'DESVINCULADO_RETROACTIVO');
    if (former && !payer) throw new BadRequestException('Excolaborador: indique quién debe pagar legalmente el beneficio (EMPLEADOR en liquidación/finiquito o ENTIDAD directamente) antes de aprobar');
    const ref = authorizationRef?.trim() || null;
    // Imputar a un excolaborador o regularizar un período ya pagado exige el respaldo de la autorización.
    if (former && payer === 'EMPLEADOR' && !ref) throw new BadRequestException('Excolaborador: para imputar el pago en su liquidación o finiquito registre el respaldo (folio, resolución o documento de la entidad que autoriza que pague el empleador)');
    const difference = (row.issues as Array<{ code: string }>).some((i) => i.code === 'RETRO_PERIODO_YA_PAGADO');
    if (difference && !ref) throw new BadRequestException('Diferencia retroactiva sobre un período ya pagado: registre el respaldo de la regularización autorizada (folio o resolución)');
    return this.prisma.$transaction(async (tx) => {
      const p = await this.createPayment(tx, row, user, `Excepción aprobada: ${reason.trim()}${former ? ` · pagador ${payer}` : ''}`, payer ?? 'EMPLEADOR', ref);
      if (!p) throw new ConflictException('El mismo beneficio ya está aprobado para pago (duplicado)');
      return p;
    });
  }

  async excludeRow(rowId: string, reason: string, user: string) {
    const row = await this.prisma.familyAllowanceImportRow.findUnique({ where: { id: rowId } });
    if (!row) throw new NotFoundException('Registro no encontrado');
    if (row.approvalStatus !== 'PENDIENTE') throw new ConflictException('Solo se excluye un registro pendiente');
    return this.prisma.familyAllowanceImportRow.update({ where: { id: rowId }, data: { approvalStatus: 'EXCLUIDO', approvalReason: reason, approvedBy: user, approvedAt: new Date() } });
  }

  payments(q: PeriodQuery) {
    return this.prisma.familyAllowancePayment.findMany({ where: { ...(q.period ? { payPeriod: q.period } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}) }, include: { retros: true }, orderBy: [{ payPeriod: 'desc' }, { approvedAt: 'desc' }], take: 1000 });
  }

  retros(q: PeriodQuery) {
    return this.prisma.familyAllowanceRetro.findMany({ where: { ...(q.period ? { payPeriod: q.period } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}) }, orderBy: [{ payPeriod: 'desc' }, { originPeriod: 'asc' }] });
  }

  async annulPayment(id: string, reason: string, user: string) {
    if (!reason?.trim()) throw new BadRequestException('Indique el motivo de la anulación');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const p = await tx.familyAllowancePayment.update({ where: { id }, data: { status: 'ANULADO', annulledBy: user, annulledAt: new Date(), annulReason: reason } });
        await tx.familyAllowanceRetro.updateMany({ where: { paymentId: id }, data: { paymentStatus: 'ANULADO' } });
        if (p.payer === 'EMPLEADOR') await this.emit(tx, p, 'CANCEL');
        return p;
      });
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (msg.includes('ASF_GUARD')) throw new ConflictException(msg.slice(msg.indexOf('ASF_GUARD')).split('\n')[0]);
      throw e;
    }
  }

  // -------------------------------------------------------------- cálculo pasivo
  private async tramos(period: string): Promise<Tramos | null> {
    const at = monthEnd(period);
    try {
      const v = async (c: string) => Number((await this.legal.resolveNumber(c, at)).value);
      const t = async (x: 'A' | 'B' | 'C') => ({ limit: await v(`ASIG_FAM_TRAMO_${x}_LIMITE_CLP`), amount: await v(`ASIG_FAM_TRAMO_${x}_MONTO_CLP`) });
      return { A: await t('A'), B: await t('B'), C: await t('C') };
    } catch { return null; }
  }

  /** Colaboradores con contrato en el período (filtros de estamento, centro de costo y unidad). */
  private async population(period: string, q: PeriodQuery) {
    const contracts = await this.prisma.contract.findMany({
      where: {
        startDate: { lte: monthEnd(period) }, OR: [{ endDate: null }, { endDate: { gte: monthStart(period) } }],
        ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(q.staffCategoryId ? { staffCategoryId: q.staffCategoryId } : {}),
        ...(q.costCenterId ? { costCenterId: q.costCenterId } : {}), ...(q.departmentId ? { position: { departmentId: q.departmentId } } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      },
      select: { employeeId: true, legalEntityId: true, staffCategory: { select: { name: true } }, costCenter: { select: { name: true } }, employee: { select: { rut: true, firstName: true, lastName: true, secondLastName: true } } },
    });
    const byEmp = new Map<string, (typeof contracts)[number]>();
    for (const c of contracts) if (!byEmp.has(c.employeeId)) byEmp.set(c.employeeId, c);
    return byEmp;
  }

  /** Cálculo GPR independiente (informativo): reconocimientos vigentes con pago, tramo acreditado o calculado y valores legales. */
  async passive(q: PeriodQuery) {
    const period = q.period;
    if (!period) throw new BadRequestException('Indique el período (AAAA-MM)');
    const pop = await this.population(period, q);
    const ids = [...pop.keys()];
    // Semestre de ingresos según el período de tramo SUSESO vigente (p. ej. 202602: ene–jun 2025; 202603: ene–jun 2026).
    const periodRows = await this.prisma.familyAllowanceCatalog.findMany({ where: { catalogType: 'PERIODO_TRAMO' } });
    const tp = tramoPeriodFor(period, periodRows.map((p) => ({ code: p.code, validFrom: dk(p.validFrom)!, validTo: dk(p.validTo), attributes: p.attributes as { semester?: [string, string] } | null })));
    const semester = tp.semester;
    const causantes = new Map((await this.prisma.familyAllowanceCatalog.findMany({ where: { catalogType: 'TIPO_CAUSANTE' } })).map((c) => [c.code, (c.attributes ?? {}) as CausanteAttributes]));
    const [members, tramoConds, results, tramos] = await Promise.all([
      this.prisma.familyMember.findMany({ where: { employeeId: { in: ids } }, select: { employeeId: true, id: true, recognitions: { select: { status: true, valuationType: true, rightFrom: true, rightTo: true, paymentAuthorized: true, causanteTypeCode: true } }, conditions: { where: { status: 'VIGENTE', validFrom: { lte: monthEnd(period) }, OR: [{ validTo: null }, { validTo: { gte: monthStart(period) } }] }, select: { kind: true } } } }),
      this.prisma.familyChargeCondition.findMany({ where: { employeeId: { in: ids }, kind: 'TRAMO', status: 'VIGENTE', validFrom: { lte: monthEnd(period) }, OR: [{ validTo: null }, { validTo: { gte: monthStart(period) } }] }, orderBy: { validFrom: 'desc' } }),
      this.prisma.payrollResult.findMany({ where: { employeeId: { in: ids }, isCurrent: true, resultType: 'REGULAR', payrollPeriod: { code: { in: semester } } }, select: { employeeId: true, totalPensionable: true, payrollPeriod: { select: { code: true } } } }),
      this.tramos(period),
    ]);
    const modes = new Map<string, PaymentMode>();
    for (const c of pop.values()) if (!modes.has(c.legalEntityId)) modes.set(c.legalEntityId, await this.modeOf(c.legalEntityId, period));
    return ids.map((id) => {
      const c = pop.get(id)!;
      const rs = results.filter((r) => r.employeeId === id);
      const months = new Set(rs.map((r) => r.payrollPeriod.code)).size;
      const income = rs.length ? { average: Math.round(rs.reduce((s, r) => s + n(r.totalPensionable), 0) / months), months } : null;
      const tc = tramoConds.find((x) => x.employeeId === id);
      const res = passiveCalculation({
        period, income, tramos,
        recognitions: members.filter((m) => m.employeeId === id).flatMap((m) => m.recognitions.map((r) => {
          const missing = requiredAccreditations(causantes.get(r.causanteTypeCode), r.valuationType).find((req) => !m.conditions.some((c) => c.kind === req)) ?? null;
          return { status: r.status, valuationType: r.valuationType, rightFrom: dk(r.rightFrom)!, rightTo: dk(r.rightTo), paymentAuthorized: r.paymentAuthorized, missingAccreditation: missing };
        })),
        tramoCondition: tc ? { tramo: tc.tramo!, averageIncome: tc.averageIncome === null ? null : n(tc.averageIncome) } : null,
      });
      const mode = modes.get(c.legalEntityId)!;
      return { employeeId: id, run: c.employee.rut, name: nameOf(c.employee), legalEntityId: c.legalEntityId, mode, informativeOnly: mode !== 'IPS_DIRECTO', tramoPeriod: tp.code, incomeSemester: [semester[0], semester.at(-1)], ...res };
    });
  }

  /** Determinación directa (empleador no afiliado a CCAF, p. ej. IPS): aprueba como pago el cálculo GPR DETERMINADO. */
  async approveDirect(dto: DirectPaymentDto, user: string) {
    const rows = (await this.passive({ period: dto.period })).filter((r) => (!dto.employeeIds?.length || dto.employeeIds.includes(r.employeeId)));
    const blocked = rows.find((x) => x.mode !== 'IPS_DIRECTO' && (dto.employeeIds ?? []).includes(x.employeeId));
    if (blocked) throw new BadRequestException(paymentSourceError({ mode: blocked.mode, path: 'CALCULO_GPR', movementType: 'NORMAL' })!);
    const eligible = rows.filter((r) => r.mode === 'IPS_DIRECTO' && r.status === 'DETERMINADO' && (r.amount ?? 0) > 0);
    let created = 0;
    const conflicts: Array<{ employeeId: string; reason: string }> = [];
    await this.prisma.$transaction(async (tx) => {
      for (const r of eligible) {
        // Una determinación por colaborador y mes (sin el monto en la clave: recalcular no duplica el pago).
        const key = `IPS|${r.run}|${dto.period}|NORMAL`;
        const existing = await tx.familyAllowancePayment.findMany({ where: { employeeId: r.employeeId, originPeriod: dto.period, status: 'APROBADO', movementType: 'NORMAL' }, select: { source: true, movementType: true, status: true } });
        const err = sourceConflict(existing, { source: 'IPS_DIRECTO', movementType: 'NORMAL' });
        if (err || (await tx.familyAllowancePayment.findUnique({ where: { dedupKey: key } }))) { conflicts.push({ employeeId: r.employeeId, reason: err ?? 'Determinación directa ya registrada para el período' }); continue; }
        const p = await tx.familyAllowancePayment.create({ data: {
          employeeId: r.employeeId, legalEntityId: r.legalEntityId, payPeriod: dto.period, originPeriod: dto.period, movementType: 'NORMAL', source: 'IPS_DIRECTO', payer: 'EMPLEADOR', entity: 'Determinación directa del empleador',
          tramo: r.tramo, chargesCount: r.charges.simple + r.charges.double + r.charges.maternal, chargesSimple: r.charges.simple, chargesDouble: r.charges.double, chargesMaternal: r.charges.maternal,
          monthAmount: r.amount!, retroAmount: 0, amount: r.amount!, dedupKey: key, approvedBy: user, approvalReason: dto.reason,
        } });
        await this.emit(tx, p, 'CREATE');
        created++;
      }
    });
    return { created, notEligible: rows.length - eligible.length, conflicts };
  }

  // ------------------------------------------------------------- conciliación
  async reconciliation(q: PeriodQuery) {
    const period = q.period;
    if (!period) throw new BadRequestException('Indique el período (AAAA-MM)');
    const [rows, payments, passive] = await Promise.all([
      this.prisma.familyAllowanceImportRow.findMany({ where: { originPeriod: period, classification: { in: ['VALIDO', 'OBSERVADO'] }, approvalStatus: { not: 'EXCLUIDO' }, employeeId: { not: null } }, select: { employeeId: true, totalAmount: true, chargesCount: true, chargeRun: true } }),
      this.prisma.familyAllowancePayment.findMany({ where: { originPeriod: period, status: 'APROBADO' } }),
      this.passive(q).catch(() => []),
    ]);
    const paidLines = payments.length ? await this.prisma.payrollResultDetail.findMany({
      where: { conceptCode: { in: AF_CONCEPTS }, sourceRecordId: { in: payments.map((p) => p.id) }, payrollResult: { isCurrent: true } },
      select: { sourceRecordId: true, amount: true, payrollResult: { select: { process: { select: { status: true } } } } },
    }) : [];
    const ids = new Set([...rows.map((r) => r.employeeId!), ...payments.map((p) => p.employeeId), ...passive.filter((p) => (p.amount ?? 0) > 0).map((p) => p.employeeId)]);
    const emps = await this.prisma.employee.findMany({ where: { id: { in: [...ids] } }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } });
    return emps.map((e) => {
      const off = rows.filter((r) => r.employeeId === e.id), pays = payments.filter((p) => p.employeeId === e.id), pas = passive.find((p) => p.employeeId === e.id);
      const employerPays = pays.filter((p) => p.payer === 'EMPLEADOR');
      const lines = paidLines.filter((l) => employerPays.some((p) => p.id === l.sourceRecordId));
      // No se presume $0 para quien la entidad no informó en el período.
      const official = off.length ? off.reduce((s, r) => s + n(r.totalAmount), 0) : null;
      const approved = pays.reduce((s, p) => s + n(p.amount), 0), entityPaid = pays.filter((p) => p.payer === 'ENTIDAD').reduce((s, p) => s + n(p.amount), 0);
      const paid = lines.filter((l) => l.payrollResult.process?.status === 'CLOSED').reduce((s, l) => s + n(l.amount), 0);
      const inPayroll = lines.filter((l) => l.payrollResult.process?.status !== 'CLOSED').reduce((s, l) => s + n(l.amount), 0);
      const officialCharges = off.reduce((s, r) => s + (r.chargesCount ?? (r.chargeRun ? 1 : 0)), 0);
      return {
        employeeId: e.id, run: e.rut, name: nameOf(e), period,
        official, informed: official !== null, gpr: pas?.amount ?? null, gprStatus: pas?.status ?? 'SIN_CONTRATO_EN_PERIODO', gprTramo: pas?.tramo ?? null, gprCharges: pas ? pas.charges.simple + pas.charges.double + pas.charges.maternal : null,
        officialCharges, approved, entityPaid, paid, inPayroll, pending: approved - entityPaid - paid - inPayroll,
        diffOfficialGpr: official === null || pas?.amount === null || pas?.amount === undefined ? null : official - pas.amount, diffOfficialApproved: (official ?? 0) - approved, diffApprovedPaid: approved - entityPaid - paid,
        mode: pas?.mode ?? null,
      };
    });
  }

  /** Persiste la conciliación (af_conciliacion) y genera o actualiza casos (no modifica pagos oficiales). */
  async generateCases(q: PeriodQuery, user: string) {
    const rec = await this.reconciliation(q);
    let created = 0, updated = 0;
    for (const r of rec) {
      const snap = { informedAmount: r.official, gprAmount: r.gpr, gprStatus: r.gprStatus, approvedAmount: r.approved, paidAmount: r.paid, inPayrollAmount: r.inPayroll, entityPaidAmount: r.entityPaid, detail: r as unknown as Prisma.InputJsonValue, computedBy: user, computedAt: new Date() };
      await this.prisma.familyAllowanceReconciliation.upsert({ where: { employeeId_period: { employeeId: r.employeeId, period: r.period } }, create: { employeeId: r.employeeId, period: r.period, ...snap }, update: snap });
    }
    const upsert = async (r: (typeof rec)[number], kind: string, difference: number, cause: string) => {
      const key = { employeeId_period_kind: { employeeId: r.employeeId, period: r.period, kind } };
      const ex = await this.prisma.familyAllowanceCase.findUnique({ where: key });
      const data = { officialAmount: r.official ?? 0, gprAmount: r.gpr, approvedAmount: r.approved, paidAmount: r.paid, difference, probableCause: cause.slice(0, 500) };
      if (!ex) { await this.prisma.familyAllowanceCase.create({ data: { employeeId: r.employeeId, period: r.period, kind, ...data } }); created++; return; }
      if ((ex.status === 'CERRADO' || ex.status === 'RESUELTO') && n(ex.difference) === difference) return;
      await this.prisma.familyAllowanceCase.update({ where: key, data: { ...data, ...(n(ex.difference) !== difference && (ex.status === 'CERRADO' || ex.status === 'RESUELTO') ? { status: 'ABIERTO', resolution: `${ex.resolution ?? ''}\n[${todayCivil()} ${user}] Reabierto: la diferencia cambió`.trim() } : {}) } });
      updated++;
    };
    for (const r of rec) {
      if (r.diffOfficialGpr !== null && r.diffOfficialGpr !== 0 && ((r.official ?? 0) > 0 || (r.gpr ?? 0) > 0)) {
        const cause = r.gprCharges !== null && r.gprCharges !== r.officialCharges ? `Cantidad de cargas: entidad ${r.officialCharges}, GPR ${r.gprCharges} reconocidas con pago` : r.gprStatus === 'ESTIMADO' ? 'Cálculo GPR estimado (antecedentes incompletos)' : `Tramo o valor: GPR tramo ${r.gprTramo ?? '—'}`;
        await upsert(r, 'OFICIAL_VS_GPR', r.diffOfficialGpr, cause);
      }
      if (r.mode === 'SIN_CONFIGURAR' && (r.gprCharges ?? 0) > 0) await upsert(r, 'FUENTE_SIN_CONFIGURAR', 0, 'El empleador no tiene modalidad de pago vigente (CCAF o IPS): no se paga por ninguna fuente hasta registrar su afiliación CCAF en Entidades legales');
      if (r.mode === 'CCAF' && !r.informed && r.approved === 0 && (r.gprCharges ?? 0) > 0) await upsert(r, 'NOMINA_CCAF_FALTANTE', 0, 'Modalidad CCAF sin nómina oficial del período: no se usa el cálculo GPR ni se repiten montos anteriores; importar y aprobar la nómina de la Caja');
      if (!r.informed && (r.gpr ?? 0) > 0 && r.mode !== 'IPS_DIRECTO') await upsert(r, 'NO_INFORMADO', -(r.gpr ?? 0), 'GPR determina derecho, pero la entidad no informó al colaborador en el período (no se presume $0): consultar a la entidad');
      if (r.diffOfficialApproved !== 0 && r.informed) await upsert(r, 'INFORMADO_VS_APROBADO', r.diffOfficialApproved, 'Registros informados por la entidad observados o pendientes de aprobación');
      if (r.diffApprovedPaid !== 0 && r.inPayroll === 0) await upsert(r, 'APROBADO_VS_PAGADO', r.diffApprovedPaid, 'Aprobado sin liquidación cerrada que lo pague (excolaborador, período cerrado o colaborador fuera de nómina)');
    }
    const retros = await this.prisma.familyAllowanceRetro.findMany({ where: { hasBreakdown: false, paymentStatus: 'PENDIENTE', ...(q.period ? { payPeriod: q.period } : {}) } });
    for (const x of retros) {
      const key = { employeeId_period_kind: { employeeId: x.employeeId, period: x.payPeriod, kind: 'RETRO_SIN_DESGLOSE' } };
      if (!(await this.prisma.familyAllowanceCase.findUnique({ where: key }))) {
        await this.prisma.familyAllowanceCase.create({ data: { employeeId: x.employeeId, period: x.payPeriod, kind: 'RETRO_SIN_DESGLOSE', officialAmount: x.authorizedAmount, approvedAmount: x.authorizedAmount, paidAmount: 0, difference: 0, probableCause: `Retroactivo consolidado ${n(x.authorizedAmount)} sin desglose por período (folio ${x.authorizationFolio ?? 's/f'}): solicitar antecedentes a la entidad` } });
        created++;
      }
    }
    return { created, updated, reviewed: rec.length };
  }

  /**
   * Fuente de pago por empleador en el período y alertas: modalidad configurada, nómina CCAF recibida,
   * colaboradores con cargas sin pago y fuentes simultáneas. No genera pagos.
   */
  async sourceStatus(q: PeriodQuery) {
    const period = q.period;
    if (!period) throw new BadRequestException('Indique el período (AAAA-MM)');
    const passive = await this.passive(q);
    const entities = [...new Set(passive.map((p) => p.legalEntityId))];
    const les = await this.prisma.legalEntity.findMany({ where: { id: { in: entities } }, select: { id: true, code: true, name: true } });
    const payments = await this.prisma.familyAllowancePayment.findMany({ where: { originPeriod: period, status: 'APROBADO', movementType: 'NORMAL', employeeId: { in: passive.map((p) => p.employeeId) } }, select: { employeeId: true, source: true } });
    const out = [];
    for (const le of les) {
      const aff = await this.affiliationOf(le.id, period);
      const mode = modeFromAffiliation(aff);
      const emps = passive.filter((p) => p.legalEntityId === le.id);
      const withCharges = emps.filter((p) => p.charges.simple + p.charges.double + p.charges.maternal > 0);
      const batches = await this.prisma.familyAllowanceImportBatch.count({ where: { payPeriod: period, OR: [{ legalEntityId: le.id }, { legalEntityId: null, rows: { some: { employeeId: { in: emps.map((e) => e.employeeId) } } } }] } });
      const paidBy = (id: string) => [...new Set(payments.filter((p) => p.employeeId === id).map((p) => p.source))];
      const alerts: Array<{ code: string; message: string; employees?: Array<string | null> }> = [];
      if (mode === 'SIN_CONFIGURAR') alerts.push({ code: 'FUENTE_SIN_CONFIGURAR', message: 'Sin modalidad de pago vigente: registre la afiliación CCAF del empleador («Afiliada» a una Caja o «Sin afiliación» = IPS) en Entidades legales. Mientras tanto no se paga asignación familiar por ninguna fuente.' });
      if (mode === 'CCAF' && batches === 0 && withCharges.length) alerts.push({ code: 'NOMINA_CCAF_FALTANTE', message: `No se ha importado la nómina oficial de la Caja para ${period}: ${withCharges.length} colaborador(es) con cargas reconocidas quedan sin pago (no se usa el cálculo GPR ni se repiten montos anteriores).`, employees: withCharges.map((e) => e.run) });
      const unpaid = withCharges.filter((e) => !paidBy(e.employeeId).length);
      if (mode === 'CCAF' && batches > 0 && unpaid.length) alerts.push({ code: 'CCAF_SIN_INFORMAR', message: `${unpaid.length} colaborador(es) con cargas reconocidas sin pago oficial aprobado en ${period}`, employees: unpaid.map((e) => e.run) });
      if (mode === 'IPS_DIRECTO' && unpaid.length) alerts.push({ code: 'IPS_PENDIENTE', message: `${unpaid.length} colaborador(es) con cargas sin determinación directa aprobada en ${period}`, employees: unpaid.map((e) => e.run) });
      const both = emps.filter((e) => paidBy(e.employeeId).length > 1);
      if (both.length) alerts.push({ code: 'FUENTES_SIMULTANEAS', message: 'Pagos mensuales de dos fuentes para el mismo colaborador y período: anule el que no corresponde', employees: both.map((e) => e.run) });
      out.push({
        legalEntityId: le.id, legalEntity: `${le.code} · ${le.name}`, period, mode,
        configuration: aff ? { status: aff.status, ccaf: aff.ccaf?.legalName ?? null, effectiveFrom: dk(aff.effectiveFrom), effectiveTo: dk(aff.effectiveTo) } : null,
        paymentSource: mode === 'CCAF' ? 'Valorización oficial importada, validada y aprobada (cálculo GPR pasivo)' : mode === 'IPS_DIRECTO' ? 'Determinación GPR aprobada (cargas reconocidas, autorización y parámetros legales)' : 'Ninguna (sin configurar)',
        employees: emps.length, withCharges: withCharges.length, ccafBatches: batches, alerts,
      });
    }
    return out;
  }

  cases(q: PeriodQuery & { status?: string }) {
    return this.prisma.familyAllowanceCase.findMany({ where: { ...(q.period ? { period: q.period } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.status ? { status: q.status } : {}) }, orderBy: [{ status: 'asc' }, { period: 'desc' }] });
  }

  async updateCase(id: string, dto: CaseUpdateDto, user: string) {
    const c = await this.prisma.familyAllowanceCase.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Caso no encontrado');
    if ((dto.status === 'RESUELTO' || dto.status === 'CERRADO') && !(dto.resolution ?? c.resolution)) throw new BadRequestException('Registre la resolución antes de resolver o cerrar el caso');
    return this.prisma.familyAllowanceCase.update({
      where: { id },
      data: {
        responsible: dto.responsible ?? c.responsible, status: dto.status ?? c.status, documents: (dto.documents ?? c.documents ?? undefined) as Prisma.InputJsonValue | undefined,
        resolution: dto.resolution ? `${c.resolution ? `${c.resolution}\n` : ''}[${todayCivil()} ${user}] ${dto.resolution}` : c.resolution,
        closedAt: dto.status === 'CERRADO' || dto.status === 'RESUELTO' ? new Date() : dto.status ? null : c.closedAt,
      },
    });
  }

  // ------------------------------------------------------- control del empleador
  addCompensation(dto: CompensationDto, user: string) {
    return this.prisma.familyAllowanceCompensation.create({ data: { ...dto, amount: new D(Math.round(dto.amount)), createdBy: user } });
  }

  async economic(q: PeriodQuery) {
    const from = q.from ?? q.period, to = q.to ?? q.period;
    if (!from || !to) throw new BadRequestException('Indique el período o el rango (AAAA-MM)');
    const out = [];
    for (const p of periodsBetween(from, to)) {
      const r = await this.reconciliation({ ...q, period: p });
      const comp = await this.prisma.familyAllowanceCompensation.aggregate({ where: { period: p, ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}) }, _sum: { amount: true } });
      const split = await this.prisma.familyAllowancePayment.aggregate({ where: { originPeriod: p, status: 'APROBADO' }, _sum: { monthAmount: true, retroAmount: true } });
      const open = await this.prisma.familyAllowanceCase.aggregate({ where: { period: p, status: { in: ['ABIERTO', 'EN_REVISION'] } }, _sum: { difference: true }, _count: { _all: true } });
      const sum = (k: 'official' | 'approved' | 'paid' | 'inPayroll' | 'pending' | 'entityPaid') => r.reduce((s, x) => s + (x[k] ?? 0), 0);
      out.push({ period: p, informed: sum('official'), approved: sum('approved'), monthly: n(split._sum.monthAmount), retroactive: n(split._sum.retroAmount), entityPaid: sum('entityPaid'), paid: sum('paid'), inPayroll: sum('inPayroll'), pending: sum('pending'), openCases: open._count._all, openDifferences: n(open._sum.difference), compensated: n(comp._sum.amount), toRecover: sum('paid') - n(comp._sum.amount) });
    }
    return out;
  }

  // ------------------------------------------------------------------ reportes
  async report(kind: string, q: PeriodQuery): Promise<{ title: string; head: string[]; rows: Cell[][] }> {
    const period = q.period ?? new Date().toISOString().slice(0, 7);
    const pop = await this.population(period, q);
    const empIds = q.employeeId ? [q.employeeId] : [...pop.keys()];
    const meta = (id: string) => { const c = pop.get(id); return [c?.staffCategory?.name ?? null, c?.costCenter?.name ?? null]; };
    const emps = async (ids: string[]) => new Map((await this.prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true } })).map((e) => [e.id, e]));
    switch (kind) {
      case 'grupo-familiar':
      case 'cargas': {
        const ms = await this.prisma.familyMember.findMany({ where: { employeeId: { in: empIds } }, include: { recognitions: true }, orderBy: [{ employeeId: 'asc' }] });
        const em = await emps(empIds);
        const ps = monthStart(period), pe = monthEnd(period);
        const rows: Cell[][] = [];
        for (const m of ms) {
          const e = em.get(m.employeeId);
          const recs = m.recognitions.length ? m.recognitions : [null];
          for (const r of recs) {
            const vig = !!r && r.status === 'VIGENTE' && r.rightFrom <= pe && (!r.rightTo || r.rightTo >= ps);
            rows.push([e?.rut ?? null, e ? nameOf(e) : null, ...meta(m.employeeId), m.run, [m.firstNames, m.paternalLastName, m.maternalLastName].filter(Boolean).join(' '), m.relationshipCode, m.registryStatus,
              r ? 'Reconocida' : 'No reconocida', r?.causanteTypeCode ?? null, r?.valuationType ?? null, r?.status ?? null, vig ? 'Vigente' : r?.status === 'EXTINGUIDA' ? 'Extinguida' : 'No vigente', vig && r!.paymentAuthorized ? 'Sí' : 'No',
              dk(r?.rightFrom), dk(r?.rightTo), r?.administeringEntityName ?? r?.administeringEntityType ?? null, r?.resolutionFolio ?? null]);
          }
        }
        return { title: kind === 'cargas' ? 'Cargas familiares' : 'Grupo familiar por colaborador',
          head: ['RUN colaborador', 'Colaborador', 'Estamento', 'Centro de costo', 'RUN integrante', 'Integrante', 'Parentesco', 'Registro', 'Reconocimiento', 'Tipo causante', 'Valorización', 'Estado reconocimiento', 'Vigencia en el período', 'Con derecho a pago', 'Derecho desde', 'Hasta', 'Entidad', 'Folio resolución'], rows };
      }
      case 'historico':
      case 'pagos': {
        const pays = await this.prisma.familyAllowancePayment.findMany({ where: { employeeId: { in: empIds }, ...(kind === 'pagos' ? { payPeriod: period } : {}) }, orderBy: [{ employeeId: 'asc' }, { payPeriod: 'asc' }] });
        const lines = pays.length ? await this.prisma.payrollResultDetail.findMany({ where: { conceptCode: { in: AF_CONCEPTS }, sourceRecordId: { in: pays.map((p) => p.id) }, payrollResult: { isCurrent: true } }, select: { sourceRecordId: true, payrollResult: { select: { process: { select: { status: true } } } } } }) : [];
        const em = await emps(empIds);
        return { title: kind === 'pagos' ? `Asignaciones pagadas y pendientes ${period}` : 'Histórico de beneficios por trabajador',
          head: ['RUN', 'Colaborador', 'Estamento', 'Centro de costo', 'Período pago', 'Período origen', 'Movimiento', 'Fuente', 'Pagador', 'Entidad', 'Folio', 'Tramo', 'Cargas con pago', 'Simples', 'Dobles', 'Maternales', 'Sin pago', 'Monto mes', 'Monto retroactivo', 'Total', 'Estado', 'Situación de pago'],
          rows: pays.map((p) => { const e = em.get(p.employeeId); const l = lines.find((x) => x.sourceRecordId === p.id);
            return [e?.rut ?? null, e ? nameOf(e) : null, ...meta(p.employeeId), p.payPeriod, p.originPeriod, p.movementType, p.source, p.payer, p.entity, p.folio, p.tramo, p.chargesCount, p.chargesSimple, p.chargesDouble, p.chargesMaternal, p.chargesWithoutPay, n(p.monthAmount), n(p.retroAmount), n(p.amount), p.status,
              p.status === 'ANULADO' ? 'Anulado' : p.payer === 'ENTIDAD' ? 'Pagado por la entidad' : !l ? 'Pendiente (sin liquidación)' : l.payrollResult.process?.status === 'CLOSED' ? 'Pagado' : 'En liquidación (no cerrada)']; }) };
      }
      case 'retroactivos': {
        const rs = await this.prisma.familyAllowanceRetro.findMany({ where: { payPeriod: period }, orderBy: [{ employeeId: 'asc' }, { originPeriod: 'asc' }] });
        const em = await emps(rs.map((r) => r.employeeId));
        return { title: `Pagos retroactivos ${period}`, head: ['RUN', 'Colaborador', 'Período origen', 'Período pago', 'Monto autorizado', 'Folio', 'Con desglose', 'Pagador', 'Estado', 'Lote', 'Observación'],
          rows: rs.map((r) => { const e = em.get(r.employeeId); return [e?.rut ?? null, e ? nameOf(e) : null, r.originPeriod ?? 'Sin desglose', r.payPeriod, n(r.authorizedAmount), r.authorizationFolio, r.hasBreakdown ? 'Sí' : 'No', r.payer, r.paymentStatus, r.batchId, r.notes]; }) };
      }
      case 'importaciones': {
        const bs = await this.batches();
        return { title: 'Importaciones por lote', head: ['Lote', 'Fecha', 'Usuario', 'Archivo', 'SHA-256', 'Entidad', 'RUT empleador', 'Plantilla', 'Período pago', 'Estado', 'Registros', 'Válidos', 'Observados', 'Rechazados', 'Monto válido', 'Aprobado por', 'Observaciones'],
          rows: bs.map((b) => { const s = (b.summary ?? {}) as Record<string, number>; return [b.id, b.createdAt.toISOString().slice(0, 16), b.createdBy, b.fileName, b.fileSha256, b.entityName, b.employerRut, b.template.code, b.payPeriod, b.status, s.received, s.VALIDO, s.OBSERVADO, s.RECHAZADO, s.amountVALIDO, b.approvedBy, b.observations]; }) };
      }
      case 'observados-rechazados': {
        const rows = await this.prisma.familyAllowanceImportRow.findMany({ where: { classification: { in: ['OBSERVADO', 'RECHAZADO'] }, approvalStatus: 'PENDIENTE', OR: [{ payPeriod: period }, { originPeriod: period }] }, orderBy: [{ batchId: 'asc' }, { rowNumber: 'asc' }] });
        return { title: 'Registros observados y rechazados', head: ['Lote', 'Fila', 'RUN', 'Nombre', 'RUN causante', 'Monto', 'Período origen', 'Estado de validación', 'Inconsistencias'],
          rows: rows.map((r) => [r.batchId, r.rowNumber, r.employeeRun, r.employeeName, r.chargeRun, r.totalAmount === null ? null : n(r.totalAmount), r.originPeriod, r.classification, (r.issues as Array<{ message: string }>).map((i) => i.message).join(' | ')]) };
      }
      case 'diferencias':
      case 'conciliacion': {
        const rec = await this.reconciliation({ ...q, period });
        const rows = kind === 'diferencias' ? rec.filter((r) => (r.diffOfficialGpr ?? 0) !== 0 || r.diffOfficialApproved !== 0 || r.diffApprovedPaid !== 0 || (!r.informed && (r.gpr ?? 0) > 0)) : rec;
        return { title: kind === 'diferencias' ? `Diferencias Caja / GPR ${period}` : `Conciliación de pagos ${period}`, head: ['RUN', 'Colaborador', 'Informado entidad', 'Cálculo GPR', 'Estado cálculo GPR', 'Aprobado', 'Pagado por la entidad', 'Pagado (cerrado)', 'En liquidación', 'Pendiente', 'Dif. entidad − GPR', 'Dif. informado − aprobado', 'Dif. aprobado − pagado'],
          rows: rows.map((r) => [r.run, r.name, r.official ?? 'No informado', r.gpr, r.gprStatus, r.approved, r.entityPaid, r.paid, r.inPayroll, r.pending, r.diffOfficialGpr, r.diffOfficialApproved, r.diffApprovedPaid]) };
      }
      case 'casos': {
        const cs = await this.prisma.familyAllowanceCase.findMany({ where: { status: { in: ['ABIERTO', 'EN_REVISION'] } }, orderBy: [{ period: 'desc' }] });
        const em = await emps(cs.map((c) => c.employeeId));
        return { title: 'Casos pendientes de resolución', head: ['RUN', 'Colaborador', 'Período', 'Tipo', 'Informado', 'GPR', 'Aprobado', 'Pagado', 'Diferencia', 'Causa probable', 'Responsable', 'Estado'],
          rows: cs.map((c) => { const e = em.get(c.employeeId); return [e?.rut ?? null, e ? nameOf(e) : null, c.period, c.kind, n(c.officialAmount), c.gprAmount === null ? null : n(c.gprAmount), n(c.approvedAmount), n(c.paidAmount), n(c.difference), c.probableCause, c.responsible, c.status]; }) };
      }
      case 'compensaciones': {
        const e = await this.economic({ ...q, from: q.from ?? period, to: q.to ?? period });
        return { title: 'Control económico del empleador', head: ['Período', 'Informado', 'Aprobado', 'Del mes', 'Retroactivo', 'Pagado por la entidad', 'Pagado en liquidación', 'En liquidación', 'Pendiente', 'Casos abiertos', 'Diferencias abiertas', 'Compensado/recuperado', 'Por recuperar'],
          rows: e.map((x) => [x.period, x.informed, x.approved, x.monthly, x.retroactive, x.entityPaid, x.paid, x.inPayroll, x.pending, x.openCases, x.openDifferences, x.compensated, x.toRecover]) };
      }
      default: throw new BadRequestException(`Reporte desconocido: ${kind}`);
    }
  }

  async reportXlsx(kind: string, q: PeriodQuery) {
    const r = await this.report(kind, q);
    return { name: `asignacion_familiar_${kind}_${q.period ?? q.from ?? ''}.xlsx`, body: workbook([{ name: r.title.slice(0, 31), rows: [r.head, ...r.rows] }]) };
  }
}

/** Monto oficial de la fila tal como vino (las correcciones de preparación no cambian montos). */
function rawAmount(r: { monthAmount: Prisma.Decimal | null; retroAmount: Prisma.Decimal | null; totalAmount: Prisma.Decimal | null; raw: unknown }, k: 'monthAmount' | 'retroAmount' | 'totalAmount') {
  const v = r[k];
  return v === null ? null : n(v);
}

function summarize(rows: Array<{ classification: string; totalAmount: number | null; monthAmount?: number | null; retroAmount?: number | null; issues: Array<{ code: string; severity: string }>; approvalStatus?: string }>) {
  const s: Record<string, number> = { received: rows.length, VALIDO: 0, OBSERVADO: 0, RECHAZADO: 0, amountVALIDO: 0, amountOBSERVADO: 0, amountRECHAZADO: 0, monthAmount: 0, retroAmount: 0, approved: 0, excluded: 0 };
  const issues: Record<string, number> = {};
  for (const r of rows) {
    s[r.classification]++; s[`amount${r.classification}`] += r.totalAmount ?? 0;
    if (r.classification !== 'RECHAZADO') { s.monthAmount += r.monthAmount ?? 0; s.retroAmount += r.retroAmount ?? 0; }
    if (r.approvalStatus === 'APROBADO') s.approved++;
    if (r.approvalStatus === 'EXCLUIDO') s.excluded++;
    for (const i of r.issues) if (i.severity !== 'INFO') issues[i.code] = (issues[i.code] ?? 0) + 1;
  }
  return { ...s, issues };
}
