import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { buildPdf, type PdfLine } from '../../common/pdf/simple-pdf.js';
import { DocumentSourcesService } from '../../document-management/document-sources.service.js';
import { readStoredFile, sha256Of } from '../../medical-leaves/private-storage.js';
import { type Day, dayOf } from '../engine/days.js';
import { PortalAuditService } from './portal-audit.service.js';
import type { PortalUser } from '../security/portal-session.guard.js';

const fmt = (d: Day | null | undefined) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '—');
const clp = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const OPEN_END = '9000-01-01';
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

/** Liquidaciones publicables: solo DEFINITIVAS (cerradas), vigentes y sin bloqueos. Nunca cálculos abiertos ni simulaciones. */
const PUBLISHED = { status: 'FINAL' as const, isCurrent: true, isBlocked: false };

const LEAVE_STATUS: Record<string, string> = { REGISTRADA: 'Registrada (en tramitación)', AUTORIZADA: 'Autorizada', RECHAZADA: 'Rechazada', REDUCIDA: 'Autorizada con reducción', ANULADA: 'Anulada' };
const PAYER_STATUS: Record<string, string> = { REQUIERE_RESOLUCION: 'Entidad pagadora por determinar', DETERMINADA: 'Entidad pagadora determinada', RESUELTA: 'Entidad pagadora resuelta' };
const LEAVE_EVENT: Record<string, string> = { CREATE: 'Licencia registrada', UPDATE: 'Datos de la licencia actualizados', DOC_UPLOAD: 'Documento incorporado al registro', PAYER_REDETERMINE: 'Entidad pagadora determinada', PAYER_RESOLVE: 'Entidad pagadora resuelta', VALUATION: 'Días de subsidio y carencia determinados', WORKFLOW: 'Cambio de estado de tramitación', ANNUL: 'Licencia anulada', LEAVE_LINK: 'Incorporada al registro de ausencias' };

/**
 * Antecedentes del colaborador para el portal (solo lectura): datos personales, contrato, liquidaciones
 * definitivas y licencias médicas. Todo se filtra por el colaborador de la sesión; nada recalcula ni
 * modifica Nómina ni Licencias Médicas. Las licencias se entregan con protección reforzada: sin
 * diagnósticos, antecedentes clínicos, profesional tratante, montos ni datos económicos del empleador.
 */
@Injectable()
export class EmployeeRecordsService {
  constructor(private readonly prisma: PrismaService, private readonly sources: DocumentSourcesService, private readonly audit: PortalAuditService) {}

  private log(p: PortalUser, eventType: string, extra: { entity?: string; entityId?: string | null; documentId?: string | null; legalEntityId?: string | null; detail?: unknown; result?: 'OK' | 'RECHAZADO' } = {}) {
    return this.audit.record({ channel: 'PORTAL', actorUserId: p.userId, actorEmail: p.email, employeeId: p.employeeId, eventType, ...extra });
  }

  // ── Datos personales y contrato ────────────────────────────────────────────────────────────────
  async personal(p: PortalUser) {
    const e = await this.prisma.employee.findUniqueOrThrow({
      where: { id: p.employeeId },
      select: { rut: true, firstName: true, lastName: true, secondLastName: true, birthDate: true, gender: true, maritalStatus: true, nationality: true, email: true, phone: true, address: true, commune: true, region: true, documentType: true, documentNumber: true, bankName: true, bankAccountType: true, bankAccountNumber: true },
    });
    await this.log(p, 'CONSULTA_DATOS_PERSONALES');
    const acc = e.bankAccountNumber ? `•••• ${e.bankAccountNumber.slice(-4)}` : null;
    return { ...e, birthDate: e.birthDate ? dayOf(e.birthDate) : null, bankAccountNumber: acc, notice: 'Si algún dato no es correcto, solicita su corrección a Recursos Humanos (derecho de rectificación).' };
  }

  async contracts(p: PortalUser) {
    const rows = await this.prisma.contract.findMany({
      where: { employeeId: p.employeeId }, orderBy: { startDate: 'desc' },
      include: { legalEntity: { select: { name: true, rut: true } }, contractType: { select: { name: true } }, laborRegime: { select: { name: true } }, position: { select: { title: true } }, staffCategory: { select: { name: true } } },
    });
    const docs = await this.prisma.employeeDocument.findMany({ where: { employeeId: p.employeeId, isSimulation: false, isOfficial: true, contractId: { in: rows.map((r) => r.id) }, category: { sensitive: false } }, select: { id: true, number: true, title: true, contractId: true, status: true, currentVersionNumber: true } });
    await this.log(p, 'CONSULTA_CONTRATO', { detail: { contratos: rows.length } });
    const today = dayOf(new Date());
    return rows.map((c) => {
      const end = c.endDate && dayOf(c.endDate) < OPEN_END ? dayOf(c.endDate) : null;
      return {
        id: c.id, number: c.contractNumber, company: c.legalEntity.name, companyRut: c.legalEntity.rut, type: c.contractType.name, regime: c.laborRegime.name, position: c.position.title, staffCategory: c.staffCategory.name,
        startDate: dayOf(c.startDate), endDate: end, weeklyHours: c.weeklyHours, baseSalary: Number(c.baseSalary),
        status: !c.isActive ? 'Inactivo' : dayOf(c.startDate) > today ? 'Por iniciar' : end && end < today ? 'Terminado' : 'Vigente',
        documents: docs.filter((d) => d.contractId === c.id).map((d) => ({ id: d.id, number: d.number, title: d.title, status: d.status, version: d.currentVersionNumber })),
      };
    });
  }

  // ── Liquidaciones ──────────────────────────────────────────────────────────────────────────────
  private async publishedOrThrow(p: PortalUser, id: string) {
    const r = await this.prisma.payrollResult.findFirst({
      where: { id, employeeId: p.employeeId, ...PUBLISHED },
      include: { payrollPeriod: { select: { year: true, month: true, paymentDate: true, referenceDate: true } }, contract: { select: { contractNumber: true, legalEntityId: true, legalEntity: { select: { name: true, legalName: true, rut: true } } } }, process: { select: { type: true, correctionNumber: true } } },
    });
    if (!r) {
      await this.log(p, 'LIQUIDACION_ACCESO_DENEGADO', { entity: 'PayrollResult', entityId: id, result: 'RECHAZADO' });
      throw new NotFoundException('Liquidación no encontrada');
    }
    return r;
  }

  private summary(r: Awaited<ReturnType<EmployeeRecordsService['publishedOrThrow']>>) {
    const kind = (r.process?.type ?? r.resultType) === 'REGULAR' ? 'REGULAR' : 'CORRECCION';
    return {
      id: r.id, period: ym(r.payrollPeriod.year, r.payrollPeriod.month), year: r.payrollPeriod.year, month: r.payrollPeriod.month,
      periodLabel: `${MONTHS[r.payrollPeriod.month - 1]} ${r.payrollPeriod.year}`, kind, correctionNumber: kind === 'CORRECCION' ? r.process?.correctionNumber ?? r.resultSequence : null,
      paymentDate: r.payrollPeriod.paymentDate ? dayOf(r.payrollPeriod.paymentDate) : null, company: r.contract.legalEntity.name, legalEntityId: r.contract.legalEntityId, contractNumber: r.contract.contractNumber,
      totalEarnings: Number(r.totalEarnings), totalDeductions: Number(r.totalDeductions), netAmount: Number(r.netAmount), calculationDate: r.calculationDate,
    };
  }

  async payslips(p: PortalUser, q: { year?: number; month?: number; legalEntityId?: string }) {
    if (q.legalEntityId && !p.legalEntityIds.includes(q.legalEntityId)) throw new NotFoundException('Empresa no encontrada');
    const rows = await this.prisma.payrollResult.findMany({
      where: { employeeId: p.employeeId, ...PUBLISHED, ...(q.legalEntityId ? { contract: { legalEntityId: q.legalEntityId } } : {}), payrollPeriod: { ...(q.year ? { year: Number(q.year) } : {}), ...(q.month ? { month: Number(q.month) } : {}) } },
      include: { payrollPeriod: { select: { year: true, month: true, paymentDate: true, referenceDate: true } }, contract: { select: { contractNumber: true, legalEntityId: true, legalEntity: { select: { name: true, legalName: true, rut: true } } } }, process: { select: { type: true, correctionNumber: true } } },
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }, { resultSequence: 'desc' }],
    });
    await this.log(p, 'CONSULTA_LIQUIDACIONES', { detail: { filtros: q, resultados: rows.length } });
    return rows.map((r) => this.summary(r));
  }

  async payslip(p: PortalUser, id: string) {
    const r = await this.publishedOrThrow(p, id);
    const details = await this.prisma.payrollResultDetail.findMany({
      where: { payrollResultId: id, informative: false, employerCost: false },
      include: { concept: { select: { category: true } } }, orderBy: [{ conceptType: 'asc' }, { sequence: 'asc' }],
    });
    const line = (d: (typeof details)[number]) => ({ code: d.conceptCode, name: d.conceptName, quantity: d.quantity === null ? null : Number(d.quantity), amount: Number(d.amount) });
    const earnings = details.filter((d) => d.conceptType === 'EARNING');
    const deductions = details.filter((d) => d.conceptType === 'DEDUCTION');
    const isTax = (d: (typeof details)[number]) => /impuesto/i.test(d.conceptName) || /IMPUESTO|IUSC/i.test(d.conceptCode);
    const informative = await this.prisma.payrollResultDetail.findMany({ where: { payrollResultId: id, informative: true, employerCost: false }, select: { conceptName: true, quantity: true, amount: true } });
    await this.log(p, 'CONSULTA_LIQUIDACION', { entity: 'PayrollResult', entityId: id, legalEntityId: r.contract.legalEntityId });
    return {
      ...this.summary(r),
      earnings: { taxable: earnings.filter((d) => d.concept.category !== 'NON_TAXABLE').map(line), nonTaxable: earnings.filter((d) => d.concept.category === 'NON_TAXABLE').map(line) },
      deductions: { legal: deductions.filter((d) => d.concept.category === 'LEGAL_DEDUCTION' && !isTax(d)).map(line), tax: deductions.filter(isTax).map(line), thirdParty: deductions.filter((d) => d.concept.category !== 'LEGAL_DEDUCTION' && !isTax(d)).map(line) },
      bases: { pensionable: Number(r.totalPensionable), taxable: Number(r.totalTaxable), health: Number(r.totalHealthBase), nonTaxableEarnings: Number(r.nonTaxableEarnings) },
      totals: { earnings: Number(r.totalEarnings), legalDeductions: Number(r.totalLegalDeductions), otherDeductions: Number(r.totalOtherDeductions), deductions: Number(r.totalDeductions), net: Number(r.netAmount) },
      informative: informative.map((d) => ({ name: d.conceptName, quantity: d.quantity === null ? null : Number(d.quantity), amount: Number(d.amount) })),
    };
  }

  /**
   * PDF de la liquidación desde Gestión Documental (documento oficial con SHA-256). Si aún no estaba
   * incorporada al expediente, se sincroniza con el servicio documental existente (no recalcula).
   */
  async payslipPdf(p: PortalUser, id: string) {
    const r = await this.publishedOrThrow(p, id);
    let doc = await this.prisma.employeeDocument.findFirst({ where: { sourceType: 'LIQUIDACION', sourceId: id, employeeId: p.employeeId, isSimulation: false } });
    if (!doc) {
      await this.sources.sync(p.employeeId, null);
      doc = await this.prisma.employeeDocument.findFirst({ where: { sourceType: 'LIQUIDACION', sourceId: id, employeeId: p.employeeId, isSimulation: false } });
    }
    if (!doc) throw new ConflictException('La liquidación aún no está disponible como documento. Comunícate con Recursos Humanos.');
    const v = await this.prisma.employeeDocumentVersion.findFirst({ where: { documentId: doc.id, signedRequests: { none: { isSimulation: true } } }, orderBy: { versionNumber: 'desc' } });
    if (!v) throw new NotFoundException('Documento sin versión disponible');
    const buffer = readStoredFile(v.storageKey);
    if (sha256Of(buffer) !== v.sha256) throw new ConflictException('El archivo no coincide con su huella registrada: se informó a la administración');
    await this.prisma.employeeDocumentAudit.create({ data: { documentId: doc.id, versionId: v.id, employeeId: p.employeeId, legalEntityId: doc.legalEntityId, action: 'DESCARGA', performedBy: `portal:${p.email}`, detail: { canal: 'PORTAL', version: v.versionNumber } } });
    await this.log(p, 'LIQUIDACION_DESCARGADA', { entity: 'PayrollResult', entityId: id, documentId: doc.id, legalEntityId: r.contract.legalEntityId, detail: { numero: doc.number, version: v.versionNumber, sha256: v.sha256 } });
    return { buffer, fileName: `${doc.status === 'ANULADO' ? 'ANULADO_' : ''}Liquidacion_${ym(r.payrollPeriod.year, r.payrollPeriod.month)}${r.process?.correctionNumber ? `_correccion${r.process.correctionNumber}` : ''}.pdf`, sha256: v.sha256 };
  }

  private async identity(p: PortalUser) {
    const e = await this.prisma.employee.findUniqueOrThrow({ where: { id: p.employeeId }, select: { rut: true, firstName: true, lastName: true, secondLastName: true } });
    return { name: [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '), rut: e.rut };
  }

  private static periodRange(from?: string, to?: string) {
    const re = /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!from || !to || !re.test(from) || !re.test(to)) throw new BadRequestException('Indica el período (mes inicial y final, AAAA-MM)');
    if (to < from) throw new BadRequestException('El mes final no puede ser anterior al inicial');
    return { from, to };
  }

  /** Reporte histórico de liquidaciones definitivas del período (generado al momento; queda trazado con su SHA-256). */
  async payslipReport(p: PortalUser, q: { from?: string; to?: string; legalEntityId?: string }) {
    const { from, to } = EmployeeRecordsService.periodRange(q.from, q.to);
    const rows = (await this.payslips(p, { legalEntityId: q.legalEntityId })).filter((r) => r.period >= from && r.period <= to).reverse();
    const who = await this.identity(p);
    const issued = new Date();
    const lines: Array<PdfLine | string> = [
      { text: `Trabajador: ${who.name}${who.rut ? ` · RUT ${who.rut}` : ''}`, bold: true },
      `Período: ${from} a ${to} · emitido el ${issued.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      'Fuente: liquidaciones definitivas (cerradas) registradas en GPR. No incluye cálculos preliminares.',
      { text: 'Período   Tipo          Empresa                      Pago         Haberes         Descuentos       Líquido', bold: true, gap: 8, size: 8 },
      ...rows.map((r) => ({ text: `${r.period}   ${(r.kind === 'REGULAR' ? 'Regular' : `Corrección ${r.correctionNumber ?? ''}`).padEnd(13)} ${r.company.slice(0, 28).padEnd(28)} ${fmt(r.paymentDate).padEnd(12)} ${clp(r.totalEarnings).padStart(14)} ${clp(r.totalDeductions).padStart(14)} ${clp(r.netAmount).padStart(14)}`, size: 8 })),
      ...(rows.length ? [{ text: `Totales: haberes ${clp(rows.reduce((s, r) => s + r.totalEarnings, 0))} · descuentos ${clp(rows.reduce((s, r) => s + r.totalDeductions, 0))} · líquido ${clp(rows.reduce((s, r) => s + r.netAmount, 0))}`, bold: true, gap: 6 }] : [{ text: 'No hay liquidaciones definitivas en el período seleccionado.', bold: true, gap: 6 }]),
    ];
    const buffer = buildPdf({ title: 'REPORTE HISTÓRICO DE LIQUIDACIONES', lines, footer: `GPR · Portal del Colaborador · reporte personal de ${who.name}` });
    const sha = sha256Of(buffer);
    await this.log(p, 'REPORTE_LIQUIDACIONES_DESCARGADO', { detail: { desde: from, hasta: to, liquidaciones: rows.length, sha256: sha } });
    return { buffer, fileName: `Reporte_liquidaciones_${from}_${to}.pdf`, sha256: sha };
  }

  // ── Licencias médicas (solo consulta y descarga) ─────────────────────────────────────────────────
  private async leaves(p: PortalUser, where: Record<string, unknown> = {}) {
    return this.prisma.medicalLeave.findMany({
      where: { employeeId: p.employeeId, ...where },
      select: {
        id: true, leaveNumber: true, issueDate: true, startDate: true, endDate: true, days: true, adminStatus: true, payerStatus: true, payerType: true, payerName: true,
        resolutionNumber: true, resolutionDate: true, annulledAt: true, createdAt: true, legalEntity: { select: { name: true } }, leaveType: { select: { name: true } },
        continuationOfId: true, continuationOf: { select: { leaveNumber: true } },
        valuations: { where: { status: 'VIGENTE' }, select: { totalDays: true, carenciaDays: true, subsidizedDays: true, method: true }, take: 1, orderBy: { version: 'desc' } },
        documents: { select: { documentType: true } },
      },
      orderBy: { startDate: 'desc' },
    });
  }

  private presentLeave(l: Awaited<ReturnType<EmployeeRecordsService['leaves']>>[number]) {
    const v = l.valuations[0];
    return {
      id: l.id, number: l.leaveNumber, type: l.leaveType.name, company: l.legalEntity.name, issueDate: dayOf(l.issueDate), startDate: dayOf(l.startDate), endDate: dayOf(l.endDate),
      registeredDays: l.days, authorizedDays: l.adminStatus === 'AUTORIZADA' || l.adminStatus === 'REDUCIDA' ? (v?.totalDays ?? l.days) : null,
      status: l.adminStatus, statusLabel: LEAVE_STATUS[l.adminStatus] ?? l.adminStatus, payerStatusLabel: PAYER_STATUS[l.payerStatus] ?? l.payerStatus,
      payer: l.payerName ? `${l.payerName}${l.payerType ? ` (${l.payerType})` : ''}` : l.payerType, subsidizedDays: v?.subsidizedDays ?? null, carenciaDays: v?.carenciaDays ?? null,
      resolutionNumber: l.resolutionNumber, resolutionDate: l.resolutionDate ? dayOf(l.resolutionDate) : null, continuationOf: l.continuationOf?.leaveNumber ?? null,
      documents: l.documents.length, annulled: !!l.annulledAt,
    };
  }

  async medicalLeaves(p: PortalUser, q: { from?: string; to?: string; status?: string }) {
    const where: Record<string, unknown> = {};
    if (q.status) where.adminStatus = q.status;
    if (q.from) where.endDate = { gte: new Date(`${q.from}T00:00:00Z`) };
    if (q.to) where.startDate = { lte: new Date(`${q.to}T00:00:00Z`) };
    const rows = await this.leaves(p, where);
    await this.log(p, 'CONSULTA_LICENCIAS_MEDICAS', { detail: { filtros: q, resultados: rows.length } });
    return rows.map((l) => this.presentLeave(l));
  }

  async medicalLeave(p: PortalUser, id: string) {
    const rows = await this.leaves(p, { id });
    if (!rows.length) {
      await this.log(p, 'LICENCIA_ACCESO_DENEGADO', { entity: 'MedicalLeave', entityId: id, result: 'RECHAZADO' });
      throw new NotFoundException('Licencia no encontrada');
    }
    const [audits, notices] = await Promise.all([
      this.prisma.medicalLeaveAudit.findMany({ where: { leaveId: id }, select: { action: true, performedAt: true }, orderBy: { performedAt: 'asc' } }),
      this.prisma.$queryRaw<Array<{ message: string; createdAt: Date }>>`SELECT message, "createdAt" FROM "lm_aviso_colaborador" WHERE "leaveId" = ${id} ORDER BY "createdAt" ASC`,
    ]);
    await this.log(p, 'CONSULTA_LICENCIA_MEDICA', { entity: 'MedicalLeave', entityId: id });
    return {
      ...this.presentLeave(rows[0]),
      // Historial de estados: solo la acción y la fecha (sin montos, valorizaciones ni datos de terceros).
      history: audits.filter((a) => LEAVE_EVENT[a.action]).map((a) => ({ at: a.performedAt, event: LEAVE_EVENT[a.action] })),
      notices: notices.map((n) => ({ message: n.message, at: n.createdAt })),
      documentsNotice: rows[0].documents.length ? `Hay ${rows[0].documents.length} documento(s) asociado(s) en el registro de Licencias Médicas. Por contener o poder contener antecedentes clínicos, no se publican en el portal; puedes solicitarlos a Recursos Humanos.` : null,
    };
  }

  private leaveLines(l: ReturnType<EmployeeRecordsService['presentLeave']>): Array<PdfLine | string> {
    return [
      { text: `Licencia N° ${l.number} · ${l.type}`, bold: true, gap: 8 },
      `Empresa: ${l.company} · emitida el ${fmt(l.issueDate)}`,
      `Período: ${fmt(l.startDate)} al ${fmt(l.endDate)} · días registrados: ${l.registeredDays}${l.authorizedDays !== null ? ` · días autorizados: ${l.authorizedDays}` : ''}`,
      `Estado: ${l.statusLabel} · ${l.payerStatusLabel}${l.payer ? ` · entidad pagadora: ${l.payer}` : ''}`,
      ...(l.subsidizedDays !== null ? [`Días subsidiados: ${l.subsidizedDays} · días de carencia: ${l.carenciaDays}`] : []),
      ...(l.resolutionNumber ? [`Resolución N° ${l.resolutionNumber}${l.resolutionDate ? ` del ${fmt(l.resolutionDate)}` : ''}`] : []),
      ...(l.continuationOf ? [`Continuación de la licencia N° ${l.continuationOf}`] : []),
    ];
  }

  async medicalLeavePdf(p: PortalUser, id: string) {
    const l = await this.medicalLeave(p, id);
    const who = await this.identity(p);
    const buffer = buildPdf({
      title: 'COMPROBANTE DE LICENCIA MÉDICA',
      lines: [
        { text: `Trabajador: ${who.name}${who.rut ? ` · RUT ${who.rut}` : ''}`, bold: true }, ...this.leaveLines(l),
        ...(l.history.length ? [{ text: 'Historial:', bold: true, gap: 8 }, ...l.history.map((h) => `  ${new Date(h.at).toISOString().slice(0, 10)} · ${h.event}`)] : []),
        ...(l.notices.length ? [{ text: 'Avisos de Recursos Humanos:', bold: true, gap: 8 }, ...l.notices.map((n) => `  ${new Date(n.at).toISOString().slice(0, 10)} · ${n.message}`)] : []),
        { text: 'Documento de uso personal del titular. No contiene diagnósticos ni antecedentes clínicos (Ley 19.628 y Ley 20.584).', gap: 12, size: 8 },
      ],
      footer: `GPR · Portal del Colaborador · emitido el ${new Date().toISOString().slice(0, 10)}`,
    });
    const sha = sha256Of(buffer);
    await this.log(p, 'LICENCIA_COMPROBANTE_DESCARGADO', { entity: 'MedicalLeave', entityId: id, detail: { sha256: sha } });
    return { buffer, fileName: `Licencia_${l.number}.pdf`, sha256: sha };
  }

  async medicalLeavesReport(p: PortalUser, q: { from?: string; to?: string; status?: string }) {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!q.from || !q.to || !re.test(q.from) || !re.test(q.to) || q.to < q.from) throw new BadRequestException('Indica el período (desde y hasta, AAAA-MM-DD)');
    const rows = await this.medicalLeaves(p, q);
    const who = await this.identity(p);
    const buffer = buildPdf({
      title: 'REPORTE HISTÓRICO DE LICENCIAS MÉDICAS',
      lines: [
        { text: `Trabajador: ${who.name}${who.rut ? ` · RUT ${who.rut}` : ''}`, bold: true },
        `Período: ${fmt(q.from)} al ${fmt(q.to)}${q.status ? ` · estado ${LEAVE_STATUS[q.status] ?? q.status}` : ''} · ${rows.length} licencia(s)`,
        ...(rows.length ? rows.flatMap((l) => this.leaveLines(l)) : [{ text: 'No hay licencias registradas en el período.', bold: true, gap: 8 }]),
        { text: `Total de días registrados: ${rows.reduce((s, l) => s + l.registeredDays, 0)}`, bold: true, gap: 10 },
        { text: 'Documento de uso personal del titular. No contiene diagnósticos ni antecedentes clínicos.', gap: 10, size: 8 },
      ],
      footer: `GPR · Portal del Colaborador · emitido el ${new Date().toISOString().slice(0, 10)}`,
    });
    const sha = sha256Of(buffer);
    await this.log(p, 'REPORTE_LICENCIAS_DESCARGADO', { detail: { desde: q.from, hasta: q.to, licencias: rows.length, sha256: sha } });
    return { buffer, fileName: `Reporte_licencias_${q.from}_${q.to}.pdf`, sha256: sha };
  }
}
