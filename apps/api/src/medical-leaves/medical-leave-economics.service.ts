import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { type MonthNet, valuate, VALUATION_RULESET, ymLabel } from './valuation-rules.js';
import type { EconomicEntryDto, ValuateDto } from './dto/medical-leave.dto.js';

const MS = 86_400_000;
const ymOf = (d: Date) => d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
const ymAdd = (ym: number, n: number) => { const t = Math.floor(ym / 100) * 12 + (ym % 100) - 1 + n; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Efecto de cada tipo de movimiento sobre los saldos. */
const RECOGNITION = new Set(['RECONOCIMIENTO', 'AJUSTE']), RECOVERY = new Set(['RECUPERACION', 'REGULARIZACION']);
/** Conceptos de descuento no considerados cotización personal legal del art. 7. */
const TAX_CODE = 'IMPUESTO_UNICO', VOLUNTARY = new Set(['SALUD_ADICIONAL']);
type Entry = { id?: string; type: string; amount: Prisma.Decimal | number; reversesId?: string | null };
/** Hay pronunciamiento de la entidad: un reconocimiento o rechazo no revertido. */
const recognitionActive = (entries: Entry[]) => {
  const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
  return entries.some((e) => (e.type === 'RECONOCIMIENTO' || e.type === 'RECHAZO') && !e.reversesId && !reversed.has(e.id));
};

/**
 * LM-3 — Valorización económica y control de recuperación de licencias médicas. Lee las
 * liquidaciones definitivas de GPR (sin recalcularlas) y los subsidios de licencias anteriores;
 * no genera conceptos de Nómina (los costos pagados por Nómina se referencian, no se duplican).
 */
@Injectable()
export class MedicalLeaveEconomicsService {
  constructor(private readonly prisma: PrismaService, private readonly leaves: MedicalLeavesService) {}

  private async leave(id: string, user: AuthenticatedUser) {
    const l = await this.prisma.medicalLeave.findUnique({ where: { id }, include: { contract: { select: { baseSalary: true } } } });
    if (!l) throw new NotFoundException('Licencia médica no encontrada');
    await this.leaves.assertScope(user, l.legalEntityId);
    return l;
  }

  /** Remuneración neta computable por mes (liquidaciones definitivas vigentes del colaborador en la empresa). */
  private async netByMonth(employeeId: string, legalEntityId: string, beforeYm: number) {
    const results = await this.prisma.payrollResult.findMany({
      where: { employeeId, isCurrent: true, status: 'FINAL', contract: { legalEntityId } },
      select: {
        id: true, totalPensionable: true, payrollPeriod: { select: { year: true, month: true } },
        details: { select: { conceptCode: true, conceptName: true, conceptType: true, amount: true, pensionable: true, employerCost: true, concept: { select: { category: true, periodicity: true } } } },
      },
    });
    const months = new Map<number, { remuneration: number; uncertain: boolean; payslips: unknown[] }>();
    for (const r of results) {
      const ym = r.payrollPeriod.year * 100 + r.payrollPeriod.month;
      if (ym >= beforeYm) continue;
      const earn = r.details.filter((d) => d.conceptType === 'EARNING' && d.pensionable);
      const included = earn.filter((d) => d.concept.periodicity === 'MENSUAL' || !d.concept.periodicity);
      const excluded = earn.filter((d) => d.concept.periodicity && d.concept.periodicity !== 'MENSUAL');
      const unclassified = earn.filter((d) => !d.concept.periodicity);
      const gross = earn.reduce((a, d) => a + num(d.amount), 0), inc = included.reduce((a, d) => a + num(d.amount), 0);
      const cap = num(r.totalPensionable) > 0 ? num(r.totalPensionable) : gross;
      const computable = Math.min(inc, cap), base = Math.min(gross, cap);
      const ratio = base > 0 ? computable / base : 0;
      const ded = r.details.filter((d) => d.conceptType === 'DEDUCTION' && !d.employerCost && d.concept.category === 'LEGAL_DEDUCTION');
      const personal = ded.filter((d) => d.conceptCode !== TAX_CODE && !VOLUNTARY.has(d.conceptCode));
      const tax = ded.filter((d) => d.conceptCode === TAX_CODE).reduce((a, d) => a + num(d.amount), 0);
      const personalSum = personal.reduce((a, d) => a + num(d.amount), 0);
      const net = computable - (personalSum + tax) * ratio;
      const m = months.get(ym) ?? { remuneration: 0, uncertain: false, payslips: [] };
      m.remuneration += net; m.uncertain ||= unclassified.length > 0;
      m.payslips.push({
        resultId: r.id, imponibleComputable: r2(computable), topeLiquidacion: r2(cap), prorrateoDescuentos: r2(ratio),
        incluidos: included.map((d) => ({ code: d.conceptCode, name: d.conceptName, amount: num(d.amount), periodicity: d.concept.periodicity ?? 'SIN DEFINIR' })),
        excluidos: excluded.map((d) => ({ code: d.conceptCode, name: d.conceptName, amount: num(d.amount), reason: `Periodicidad ${d.concept.periodicity} (art. 10)` })),
        cotizaciones: personal.map((d) => ({ code: d.conceptCode, amount: num(d.amount) })), impuesto: tax,
        noDescontados: ded.filter((d) => VOLUNTARY.has(d.conceptCode)).map((d) => ({ code: d.conceptCode, amount: num(d.amount), reason: 'Cotización voluntaria adicional' })),
        neta: r2(net),
      });
      months.set(ym, m);
    }
    return months;
  }

  /** Subsidios devengados por licencias anteriores con subsidio al trabajador, distribuidos por día y mes. */
  private async previousSubsidies(employeeId: string, exceptId: string, from: Date, to: Date) {
    const prev = await this.prisma.medicalLeave.findMany({
      where: { employeeId, id: { not: exceptId }, annulledAt: null, remunerationResponsible: 'SUBSIDIO', startDate: { lte: to }, endDate: { gte: from } },
      include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: { select: { id: true, type: true, amount: true, reversesId: true } } },
    });
    const byMonth = new Map<number, { amount: number; estimated: boolean; items: unknown[] }>();
    for (const l of prev) {
      const v = l.valuations[0];
      if (!v || !v.subsidizedDays) continue;
      const recognized = l.economicEntries.filter((e) => RECOGNITION.has(e.type) || e.type === 'RECHAZO').reduce((a, e) => a + (e.type === 'RECHAZO' ? -num(e.amount) : num(e.amount)), 0);
      const hasRecognition = recognitionActive(l.economicEntries);
      const daily = (hasRecognition ? recognized : num(v.amount)) / v.subsidizedDays;
      const perMonth = new Map<number, number>();
      for (let d = v.carenciaDays; d < v.totalDays; d++) { const ym = ymOf(new Date(l.startDate.getTime() + d * MS)); perMonth.set(ym, (perMonth.get(ym) ?? 0) + 1); }
      for (const [ym, days] of perMonth) {
        const m = byMonth.get(ym) ?? { amount: 0, estimated: false, items: [] };
        m.amount += daily * days; m.estimated ||= !hasRecognition;
        m.items.push({ leaveNumber: l.leaveNumber, valuationVersion: v.version, days, amount: r2(daily * days), origin: hasRecognition ? 'RECONOCIDO' : 'PROYECTADO' });
        byMonth.set(ym, m);
      }
    }
    return byMonth;
  }

  private async parameter(code: string, on: Date) {
    return this.prisma.legalParameter.findFirst({
      where: { parameterCode: code, status: 'APPROVED', isExample: false, scopeKey: 'GLOBAL', effectiveFrom: { lte: on }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }] },
      orderBy: { effectiveFrom: 'desc' }, select: { id: true, numericValue: true, effectiveFrom: true, sourceName: true },
    });
  }

  /** Calcula y guarda una nueva versión de la valorización (la anterior queda reemplazada, no se borra). */
  async valuate(id: string, dto: ValuateDto, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    if (l.annulledAt) throw new BadRequestException('Una licencia anulada no se valoriza');
    const current = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: id, status: 'VIGENTE' } });
    if (current && !dto.reason?.trim()) throw new BadRequestException('Indique el motivo del recálculo (la versión anterior se conserva)');
    if ((dto.ipcVariationPct === undefined) !== (dto.ipcSource === undefined)) throw new BadRequestException('La variación del IPC requiere su fuente');
    const startYm = ymOf(l.startDate);
    const net = await this.netByMonth(l.employeeId, l.legalEntityId, startYm);
    const windowFrom = new Date(Date.UTC(Math.floor(ymAdd(startYm, -13) / 100), (ymAdd(startYm, -13) % 100) - 1, 1));
    const subs = await this.previousSubsidies(l.employeeId, id, windowFrom, new Date(l.startDate.getTime() - MS));
    const yms = new Set([...net.keys(), ...subs.keys()].filter((ym) => ym < startYm));
    const months: MonthNet[] = [...yms].sort((a, b) => b - a).map((ym) => ({
      ym, remuneration: net.get(ym)?.remuneration ?? 0, subsidy: subs.get(ym)?.amount ?? 0, uncertain: !!net.get(ym)?.uncertain || !!subs.get(ym)?.estimated,
    }));
    const older = [...net.entries()].filter(([ym, m]) => ym < ymAdd(startYm, -3) && m.remuneration > 0).sort((a, b) => b[0] - a[0])[0];
    const imm = await this.parameter('IMM_NO_REMUNERACIONAL', l.startDate);
    const prevEnd = await this.prisma.medicalLeave.findFirst({ where: { employeeId: l.employeeId, id: { not: id }, annulledAt: null, endDate: new Date(l.startDate.getTime() - MS) }, select: { id: true } });
    const v = valuate({
      leaveTypeCode: l.leaveTypeCode, startYm, totalDays: l.days, remunerationResponsible: l.remunerationResponsible,
      months, lastPayslip: older ? { ym: older[0], net: older[1].remuneration } : null, contractSalary: l.contract ? num(l.contract.baseSalary) : null,
      minimumIncome: imm?.numericValue ? num(imm.numericValue) : null, ipcVariationPct: dto.ipcVariationPct ?? null, contiguousPrevious: !!prevEnd,
    });
    const detail = {
      ...v,
      months: months.map((m) => ({ period: ymLabel(m.ym), remuneration: r2(m.remuneration), subsidy: r2(m.subsidy), payslips: net.get(m.ym)?.payslips ?? [], subsidies: subs.get(m.ym)?.items ?? [] })),
      parameters: { IMM_NO_REMUNERACIONAL: imm ? { id: imm.id, value: num(imm.numericValue), effectiveFrom: dayOfDate(imm.effectiveFrom), source: imm.sourceName } : null,
        ipc: dto.ipcVariationPct === undefined ? null : { variationPct: dto.ipcVariationPct, source: dto.ipcSource } },
      payer: { payerType: l.payerType, payerName: l.payerName, payerStatus: l.payerStatus, remunerationResponsible: l.remunerationResponsible },
    };
    return this.prisma.$transaction(async (tx) => {
      if (current) await tx.medicalLeaveValuation.update({ where: { id: current.id }, data: { status: 'REEMPLAZADA' } });
      const created = await tx.medicalLeaveValuation.create({
        data: {
          leaveId: id, version: (current?.version ?? 0) + 1, ruleset: VALUATION_RULESET, method: v.method, source: v.source, completeness: v.completeness,
          monthlyBase: v.monthlyBase, dailyBase: v.dailyApplied, totalDays: v.totalDays, carenciaDays: v.carenciaDays, subsidizedDays: v.subsidizedDays,
          amount: v.amount, recoverableAmount: v.recoverableAmount, employerContinuityCost: v.employerContinuityCost,
          detail: detail as unknown as Prisma.InputJsonValue, reason: dto.reason?.trim() || null, createdBy: user?.email ?? null,
        },
      });
      await this.leaves.audit(tx, id, 'VALUATION', user, { version: created.version, method: v.method, source: v.source, amount: v.amount, reason: created.reason });
      await this.syncStatus(tx, id);
      return created;
    });
  }

  // ── Control económico ──────────────────────────────────────────────────
  private balances(l: { remunerationResponsible: string | null }, v: { amount: Prisma.Decimal; recoverableAmount: Prisma.Decimal | null; employerContinuityCost: Prisma.Decimal } | null, entries: Entry[]) {
    const sum = (types: Set<string> | string) => entries.filter((e) => (typeof types === 'string' ? e.type === types : types.has(e.type))).reduce((a, e) => a + num(e.amount), 0);
    const recognitions = entries.filter((e) => e.type === 'RECONOCIMIENTO').reduce((a, e) => a + num(e.amount), 0);
    const recognized = recognitions + sum('AJUSTE') - sum('RECHAZO');
    const hasRecognition = recognitionActive(entries);
    const projected = v ? num(v.amount) : null;
    const recoverable = l.remunerationResponsible === 'EMPLEADOR';
    const recovered = sum(RECOVERY);
    const target = recoverable ? (hasRecognition ? recognized : num(v?.recoverableAmount)) : 0;
    return {
      projected, recognized: hasRecognition ? r2(recognized) : null, recovered: r2(recovered), recoverable,
      pending: recoverable ? r2(Math.max(0, target - recovered)) : 0,
      difference: hasRecognition && projected !== null ? r2(recognized - projected) : null,
      employerCost: r2(sum('COSTO_EMPLEADOR') + num(v?.employerContinuityCost)), employerCostRegistered: r2(sum('COSTO_EMPLEADOR')), employerContinuityCost: num(v?.employerContinuityCost),
      target: r2(target),
    };
  }

  /** Estado financiero derivado (nunca declara pérdida/incobrable automáticamente). */
  private async syncStatus(tx: Prisma.TransactionClient, id: string) {
    const l = await tx.medicalLeave.findUniqueOrThrow({ where: { id }, include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: true } });
    if (['INCOBRABLE', 'OBSERVADA'].includes(l.financialStatus)) return;
    const b = this.balances(l, l.valuations[0] ?? null, l.economicEntries);
    const fullyRejected = b.recognized !== null && b.recognized <= 0 && l.economicEntries.some((e) => e.type === 'RECHAZO');
    const status = !l.valuations[0] ? 'PENDIENTE_VALORIZACION'
      : fullyRejected ? 'SIN_DERECHO'
        : !b.recoverable ? (l.remunerationResponsible === 'SUBSIDIO' && b.recognized !== null ? 'PAGADA_TRABAJADOR' : 'PROYECTADA')
          : b.recovered <= 0 ? (b.recognized !== null ? 'PENDIENTE_COBRO' : 'PROYECTADA')
            : b.pending > 0 ? 'PARCIALMENTE_RECUPERADA' : 'TOTALMENTE_RECUPERADA';
    if (status !== l.financialStatus) await tx.medicalLeave.update({ where: { id }, data: { financialStatus: status } });
  }

  async economics(id: string, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    const [valuations, entries] = await Promise.all([
      this.prisma.medicalLeaveValuation.findMany({ where: { leaveId: id }, orderBy: { version: 'desc' } }),
      this.prisma.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id }, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }], include: { document: { select: { originalName: true, documentType: true } } } }),
    ]);
    const current = valuations.find((v) => v.status === 'VIGENTE') ?? null;
    return { financialStatus: l.financialStatus, remunerationResponsible: l.remunerationResponsible, balances: this.balances(l, current, entries), valuations, entries };
  }

  async addEntry(id: string, dto: EconomicEntryDto, user: AuthenticatedUser) {
    const l = await this.leave(id, user);
    if (l.annulledAt) throw new BadRequestException('Una licencia anulada no registra movimientos');
    const current = await this.prisma.medicalLeaveValuation.findFirst({ where: { leaveId: id, status: 'VIGENTE' } });
    if (!current) throw new BadRequestException('Valorice la licencia antes de registrar movimientos económicos');
    const t = (s?: string) => s?.trim() || null;
    if (!['AJUSTE', 'REGULARIZACION'].includes(dto.type) && dto.amount <= 0) throw new BadRequestException('El importe debe ser positivo');
    if (dto.amount === 0) throw new BadRequestException('El importe no puede ser cero');
    if (['AJUSTE', 'REGULARIZACION', 'RECHAZO'].includes(dto.type) && !t(dto.notes)) throw new BadRequestException('Indique el motivo en las notas');
    if (dto.type === 'RECUPERACION' || dto.type === 'REGULARIZACION') {
      if (l.remunerationResponsible !== 'EMPLEADOR') throw new BadRequestException('El subsidio lo percibe el trabajador: un pago a él no constituye recuperación del empleador');
    }
    if (dto.type === 'RECUPERACION') {
      if (!t(dto.institutionName) || !t(dto.reference) || !dto.documentId) throw new BadRequestException('Una recuperación requiere institución, referencia y comprobante');
    }
    if (dto.documentId) {
      const doc = await this.prisma.medicalLeaveDocument.findUnique({ where: { id: dto.documentId }, select: { leaveId: true, status: true } });
      if (!doc || doc.leaveId !== id || doc.status !== 'ACTIVE') throw new BadRequestException('El comprobante debe ser un documento vigente de esta licencia');
    }
    if (dto.type === 'COSTO_EMPLEADOR' && (!t(dto.basis) || !dto.category)) throw new BadRequestException('Un costo del empleador requiere categoría y fundamento legal o contractual');
    if (dto.type === 'COSTO_EMPLEADOR' && dto.category === 'CARENCIA' && l.remunerationResponsible === 'EMPLEADOR') {
      throw new BadRequestException('En regímenes con continuidad remuneracional la carencia ya está considerada en la valorización (pagada por Nómina)');
    }
    return this.prisma.$transaction(async (tx) => {
      const entries = await tx.medicalLeaveEconomicEntry.findMany({ where: { leaveId: id } });
      const b = this.balances(l, current, [...entries, { type: dto.type, amount: dto.amount }]);
      if (RECOVERY.has(dto.type) && b.recovered > b.target + 0.005) throw new ConflictException(`La recuperación (${b.recovered}) excede el monto a recuperar (${b.target}): registre primero el reconocimiento o un ajuste`);
      if (b.recovered < -0.005) throw new ConflictException('El monto recuperado no puede quedar negativo');
      const e = await tx.medicalLeaveEconomicEntry.create({
        data: { leaveId: id, type: dto.type, entryDate: dto.entryDate, amount: dto.amount, institutionName: t(dto.institutionName), reference: t(dto.reference), documentId: dto.documentId ?? null,
          category: dto.type === 'COSTO_EMPLEADOR' ? dto.category ?? null : null, basis: t(dto.basis), payrollReference: t(dto.payrollReference), notes: t(dto.notes), createdBy: user?.email ?? null },
      });
      await this.leaves.audit(tx, id, 'ECONOMIC_ENTRY', user, { type: e.type, amount: num(e.amount), entryDate: dayOfDate(e.entryDate), reference: e.reference });
      await this.syncStatus(tx, id);
      return e;
    });
  }

  /** Reverso de un movimiento (no se modifica ni elimina el original). */
  async reverse(id: string, entryId: string, reason: string, user: AuthenticatedUser) {
    await this.leave(id, user);
    const e = await this.prisma.medicalLeaveEconomicEntry.findUnique({ where: { id: entryId }, include: { reversedBy: { select: { id: true } } } });
    if (!e || e.leaveId !== id) throw new NotFoundException('Movimiento no encontrado');
    if (e.reversesId) throw new BadRequestException('Un reverso no se revierte: registre un nuevo movimiento');
    if (e.reversedBy) throw new BadRequestException('El movimiento ya fue revertido');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.medicalLeaveEconomicEntry.create({
        data: { leaveId: id, type: e.type, entryDate: new Date(`${dayOfDate(new Date())}T00:00:00Z`), amount: -num(e.amount), institutionName: e.institutionName, reference: e.reference, category: e.category,
          notes: `Reverso: ${reason.trim()}`, reversesId: e.id, createdBy: user?.email ?? null },
      });
      await this.leaves.audit(tx, id, 'ECONOMIC_REVERSE', user, { reverses: e.id, type: e.type, amount: -num(e.amount), reason: reason.trim() });
      await this.syncStatus(tx, id);
      return r;
    });
  }
}
