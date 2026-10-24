import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate } from '../common/utils/date-only.js';
import { workbook } from '../common/utils/xlsx.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { MedicalLeavesService } from './medical-leaves.service.js';
import { MedicalLeaveEconomicsService } from './medical-leave-economics.service.js';
import { openFile, saveFile, validateFile } from './private-storage.js';
import {
  aggregate, AGING_BUCKETS, AMOUNT_MEASURES, compare, type CubeDimension, type CubeNode, type DateBasis, type Fact, flatten, reconciles, toCents,
} from './reimbursement-cube.js';
import type { AllocateReimbursementDto, CreateReimbursementDto, CubeQuery, ListReimbursementsQuery } from './dto/medical-leave.dto.js';

type Upload = { originalname: string; size: number; buffer: Buffer; mimetype: string };
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const r2 = (n: number) => Math.round(n * 100) / 100;
const DAY = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (d: Date, n: number) => dayOfDate(new Date(d.getTime() + n * 86_400_000));
const DIM_LABEL: Record<CubeDimension, string> = { gapCoverage: 'Cobertura de la brecha', legalEntity: 'Empresa', institution: 'Institución', institutionType: 'Tipo de institución', employee: 'Colaborador', leave: 'Licencia', period: 'Período', financialStatus: 'Estado financiero', regime: 'Régimen', leaveType: 'Tipo de licencia' };
const MEASURE_LABEL: Record<string, string> = { projected: 'Subsidio proyectado', projectedRecoverable: 'Recuperable proyectado', recognized: 'Reconocido', recovered: 'Recuperado', pending: 'Pendiente', rejected: 'Rechazado', difference: 'Diferencia reconocido − proyectado', contributions: 'Aportes empresariales', gap: 'Brecha remuneracional', gapCap: 'Brecha por tope', gapCovered: 'Brecha cubierta por obligación', contributionsPending: 'Aporte pendiente de pago', target: 'Monto a recuperar', days: 'Días', licences: 'Licencias', employees: 'Colaboradores', recoveryPct: '% recuperación' };
const AGING_LABEL: Record<string, string> = { notDue: 'No vencido', d0_30: '0–30 días', d31_60: '31–60 días', d61_90: '61–90 días', d91_180: '91–180 días', d180: '> 180 días' };

/**
 * LM-5B — Reintegros Institucionales: cada ingreso de una entidad pagadora se registra como cabecera
 * (con comprobante) y se distribuye en asignaciones a licencias con conciliación exacta (lo asignado
 * nunca supera el ingreso; la base lo garantiza). Lo asignado, el saldo por conciliar, la cuenta
 * corriente por licencia y el cubo se derivan siempre de licencias y movimientos.
 */
@Injectable()
export class InstitutionalReimbursementsService {
  constructor(private readonly prisma: PrismaService, private readonly leaves: MedicalLeavesService, private readonly economics: MedicalLeaveEconomicsService) {}

  private event(tx: Prisma.TransactionClient, reimbursementId: string, action: string, user: AuthenticatedUser, detail: Record<string, unknown>) {
    return tx.institutionalReimbursementEvent.create({ data: { reimbursementId, action, detail: detail as Prisma.InputJsonValue, performedBy: user?.email ?? null } });
  }

  private async header(id: string, user: AuthenticatedUser) {
    const h = await this.prisma.institutionalReimbursement.findUnique({ where: { id } });
    if (!h) throw new NotFoundException('Reintegro no encontrado');
    await this.leaves.assertScope(user, h.legalEntityId);
    return h;
  }

  /** Estado derivado de las asignaciones vigentes (netas de reversos). */
  private view(h: { amount: Prisma.Decimal; annulledAt: Date | null }, allocations: { amount: Prisma.Decimal }[]) {
    const allocated = r2(allocations.reduce((a, e) => a + num(e.amount), 0)), amount = num(h.amount), unallocated = r2(amount - allocated);
    const status = h.annulledAt ? 'ANULADO' : allocated === 0 ? 'SIN_ASIGNAR' : unallocated === 0 ? 'CONCILIADO' : 'EN_CONCILIACION';
    return { allocated, unallocated, status };
  }

  async create(dto: CreateReimbursementDto, user: AuthenticatedUser) {
    await this.leaves.assertScope(user, dto.legalEntityId);
    const name = dto.institutionName.trim(), reference = dto.reference.trim();
    const dup = await this.prisma.institutionalReimbursement.findFirst({ where: { legalEntityId: dto.legalEntityId, institutionName: { equals: name, mode: 'insensitive' }, reference: { equals: reference, mode: 'insensitive' } }, select: { id: true } });
    if (dup) throw new ConflictException('Ya existe un reintegro de esa institución con la misma referencia');
    return this.prisma.$transaction(async (tx) => {
      const h = await tx.institutionalReimbursement.create({ data: { legalEntityId: dto.legalEntityId, institutionType: dto.institutionType, institutionName: name, receiptDate: dto.receiptDate, amount: dto.amount, reference, notes: dto.notes?.trim() || null, createdBy: user?.email ?? null } });
      await this.event(tx, h.id, 'REGISTRO', user, { amount: dto.amount, receiptDate: dayOfDate(dto.receiptDate), institutionType: dto.institutionType, institutionName: name, reference });
      return h;
    });
  }

  async list(q: ListReimbursementsQuery, user: AuthenticatedUser) {
    const scope = await this.leaves.scope(user);
    const rows = await this.prisma.institutionalReimbursement.findMany({
      where: { ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(q.institutionType ? { institutionType: q.institutionType } : {}),
        ...(q.from || q.to ? { receiptDate: { ...(q.from ? { gte: DAY(q.from) } : {}), ...(q.to ? { lte: DAY(q.to) } : {}) } } : {}) },
      include: { allocations: { select: { amount: true } }, legalEntity: { select: { name: true } }, _count: { select: { documents: true } } }, orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
    });
    const out = rows.map(({ allocations, _count, ...h }) => ({ ...h, amount: num(h.amount), receiptDate: dayOfDate(h.receiptDate), documents: _count.documents, ...this.view(h, allocations) }));
    return q.status ? out.filter((r) => r.status === q.status) : out;
  }

  async get(id: string, user: AuthenticatedUser) {
    await this.header(id, user);
    const h = await this.prisma.institutionalReimbursement.findUniqueOrThrow({
      where: { id },
      include: {
        legalEntity: { select: { name: true } },
        allocations: { orderBy: { createdAt: 'asc' }, include: { leave: { select: { id: true, leaveNumber: true, startDate: true, endDate: true, employee: { select: { rut: true, firstName: true, lastName: true } } } } } },
        documents: { orderBy: { uploadedAt: 'asc' }, select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, uploadedAt: true, uploadedBy: true } },
        events: { orderBy: { performedAt: 'asc' } },
      },
    });
    const reversed = new Set(h.allocations.map((a) => a.reversesId).filter(Boolean));
    return {
      ...h, amount: num(h.amount), receiptDate: dayOfDate(h.receiptDate), ...this.view(h, h.allocations),
      allocations: h.allocations.map((a) => ({ id: a.id, leaveId: a.leaveId, leaveNumber: a.leave.leaveNumber, employee: `${a.leave.employee.rut ?? ''} · ${a.leave.employee.firstName} ${a.leave.employee.lastName}`,
        reposo: `${dayOfDate(a.leave.startDate)} a ${dayOfDate(a.leave.endDate)}`, amount: num(a.amount), reversesId: a.reversesId, reversed: reversed.has(a.id), createdAt: a.createdAt, createdBy: a.createdBy })),
    };
  }

  async upload(id: string, file: Upload | undefined, documentType: string, notes: string | undefined, user: AuthenticatedUser) {
    const h = await this.header(id, user);
    if (h.annulledAt) throw new BadRequestException('Un reintegro anulado no incorpora documentos');
    const { mime, sha256 } = validateFile(file);
    if (await this.prisma.institutionalReimbursementDocument.findFirst({ where: { reimbursementId: id, sha256 }, select: { id: true } })) throw new ConflictException('El mismo archivo ya está incorporado al reintegro');
    const storageKey = saveFile('institutional-reimbursements', file!.buffer);
    return this.prisma.$transaction(async (tx) => {
      const doc = await tx.institutionalReimbursementDocument.create({
        data: { reimbursementId: id, documentType, originalName: file!.originalname.slice(0, 255), mimeType: mime, sizeBytes: file!.size, sha256, storageKey, notes: notes?.trim() || null, uploadedBy: user?.email ?? null },
        select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, uploadedAt: true },
      });
      await this.event(tx, id, 'DOCUMENTO', user, { documentId: doc.id, documentType, sizeBytes: doc.sizeBytes, sha256 });
      return doc;
    });
  }

  async open(documentId: string, user: AuthenticatedUser, mode: 'VIEW' | 'DOWNLOAD') {
    const doc = await this.prisma.institutionalReimbursementDocument.findUnique({ where: { id: documentId }, include: { reimbursement: { select: { legalEntityId: true } } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.leaves.assertScope(user, doc.reimbursement.legalEntityId);
    const stream = openFile(doc.storageKey);
    await this.prisma.institutionalReimbursementEvent.create({ data: { reimbursementId: doc.reimbursementId, action: mode === 'VIEW' ? 'DOC_VISTA' : 'DOC_DESCARGA', detail: { documentId }, performedBy: user?.email ?? null } });
    return { stream, doc };
  }

  /**
   * Distribuye el ingreso entre licencias en una sola transacción: o se registran todas las
   * asignaciones o ninguna. Con exact = true la distribución debe cubrir exactamente el saldo por
   * conciliar del reintegro (transferencia que agrupa varias licencias).
   */
  async allocate(id: string, dto: AllocateReimbursementDto, user: AuthenticatedUser) {
    const h = await this.header(id, user);
    if (h.annulledAt) throw new BadRequestException('El reintegro está anulado');
    if (!dto.allocations?.length) throw new BadRequestException('Indique al menos una licencia y su monto');
    const ids = dto.allocations.map((a) => a.leaveId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Una licencia figura más de una vez en la distribución');
    if (!(await this.prisma.institutionalReimbursementDocument.count({ where: { reimbursementId: id } }))) throw new BadRequestException('Incorpore el comprobante del ingreso antes de asignarlo');
    const cents = dto.allocations.reduce((a, x) => a + toCents(x.amount), 0);
    return this.prisma.$transaction(async (tx) => {
      // Bloqueo de la cabecera: asignaciones concurrentes se serializan.
      await tx.$queryRaw`SELECT id FROM "InstitutionalReimbursement" WHERE id = ${id} FOR UPDATE`;
      const current = await tx.medicalLeaveEconomicEntry.aggregate({ where: { reimbursementId: id }, _sum: { amount: true } });
      const unallocatedCents = toCents(num(h.amount)) - toCents(num(current._sum.amount));
      if (cents > unallocatedCents) throw new ConflictException(`La distribución (${cents / 100}) excede el saldo por conciliar del reintegro (${unallocatedCents / 100})`);
      if (dto.exact && cents !== unallocatedCents) throw new ConflictException(`La distribución (${cents / 100}) no cuadra con el saldo por conciliar (${unallocatedCents / 100})`);
      const created = [];
      for (const a of dto.allocations) created.push(await this.economics.allocateRecovery(tx, a.leaveId, h, r2(a.amount), user));
      await this.event(tx, id, 'ASIGNACION', user, { allocations: created.map((e) => ({ entryId: e.id, leaveId: e.leaveId, amount: num(e.amount) })), total: cents / 100, notes: dto.notes?.trim() || null });
      return { reimbursementId: id, allocated: created.map((e) => ({ id: e.id, leaveId: e.leaveId, amount: num(e.amount) })), unallocated: (unallocatedCents - cents) / 100 };
    }, { timeout: 30_000 });
  }

  /** Reverso de una asignación (el movimiento original se conserva; se registra su reverso). */
  async reverseAllocation(id: string, entryId: string, reason: string, user: AuthenticatedUser) {
    const h = await this.header(id, user);
    const e = await this.prisma.medicalLeaveEconomicEntry.findUnique({ where: { id: entryId } });
    if (!e || e.reimbursementId !== h.id) throw new NotFoundException('Asignación no encontrada en este reintegro');
    return this.economics.reverse(e.leaveId, entryId, reason, user);
  }

  /** Anulación: solo sin asignaciones vigentes (se revierten primero); el registro se conserva. */
  async annul(id: string, reason: string, user: AuthenticatedUser) {
    const h = await this.header(id, user);
    if (h.annulledAt) throw new BadRequestException('El reintegro ya está anulado');
    const s = await this.prisma.medicalLeaveEconomicEntry.aggregate({ where: { reimbursementId: id }, _sum: { amount: true } });
    if (Math.abs(num(s._sum.amount)) > 0.005) throw new ConflictException('El reintegro tiene asignaciones vigentes: reviértalas antes de anularlo');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.institutionalReimbursement.update({ where: { id }, data: { annulledAt: new Date(), annulReason: reason.trim() } });
      await this.event(tx, id, 'ANULACION', user, { reason: reason.trim() });
      return r;
    });
  }

  // ── Cubo multidimensional ─────────────────────────────────────────────
  private async facts(q: CubeQuery, user: AuthenticatedUser, basis: DateBasis, dueDays: number) {
    const scope = await this.leaves.scope(user);
    const leaves = await this.prisma.medicalLeave.findMany({
      where: { annulledAt: null, ...(scope ? { legalEntityId: { in: scope } } : {}), ...(q.legalEntityId ? { legalEntityId: q.legalEntityId } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}),
        ...(q.institutionType ? { payerType: q.institutionType } : {}), ...(q.financialStatus ? { financialStatus: q.financialStatus } : {}), ...(q.laborRegimeId ? { laborRegimeId: q.laborRegimeId } : {}) },
      include: { valuations: { where: { status: 'VIGENTE' } }, economicEntries: { include: { reimbursement: { select: { receiptDate: true } } } }, employee: { select: { rut: true, firstName: true, lastName: true } },
        legalEntity: { select: { name: true } }, laborRegime: { select: { name: true } }, leaveType: { select: { name: true } } },
    });
    const payroll = await this.economics.payrollContributions(leaves.map((l) => l.id));
    const facts: Fact[] = [];
    for (const l of leaves) {
      const v = l.valuations[0] ?? null, entries = l.economicEntries;
      const b = this.economics.balances(l, v, [...entries, ...(payroll.get(l.id) ?? [])]);
      const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
      const recognitions = entries.filter((e) => e.type === 'RECONOCIMIENTO' && !e.reversesId && !reversed.has(e.id)).map((e) => dayOfDate(e.entryDate)).sort();
      const firstRecognition = recognitions[0] ?? null;
      const dims: Fact['dims'] = {
        legalEntity: { key: l.legalEntityId, label: l.legalEntity.name },
        institution: { key: `${l.payerType ?? '-'}|${(l.payerName ?? '').toUpperCase()}`, label: l.payerName ?? l.payerType ?? 'Sin determinar' },
        institutionType: { key: l.payerType ?? '-', label: l.payerType ?? 'Sin determinar' },
        employee: { key: l.employeeId, label: `${l.employee.rut ?? ''} · ${l.employee.firstName} ${l.employee.lastName}` },
        leave: { key: l.id, label: `${l.leaveNumber} (${dayOfDate(l.startDate)} a ${dayOfDate(l.endDate)})` },
        financialStatus: { key: l.financialStatus, label: l.financialStatus },
        regime: { key: l.laborRegimeId ?? '-', label: l.laborRegime?.name ?? 'Sin régimen' },
        leaveType: { key: l.leaveTypeCode, label: l.leaveType.name },
        gapCoverage: (() => { const g = b.gap as { coverage?: { kind?: string; base?: string | null; pct?: number | null } } | null; const k = g?.coverage?.kind ?? 'SIN_DETERMINAR';
          const key = k === 'OBLIGACION' ? `OBLIGACION_${g!.coverage!.base}_${g!.coverage!.pct}` : k;
          return { key, label: k === 'OBLIGACION' ? `Obligación: ${g!.coverage!.pct} % de la ${g!.coverage!.base === 'TOTAL' ? 'brecha total' : 'diferencia por tope'}` : k === 'CONTINUIDAD' ? 'Mantención de remuneraciones' : k === 'SIN_OBLIGACION' ? 'Sin obligación (referencial)' : 'Sin brecha determinada' }; })(),
      };
      const cents = {
        projected: toCents(b.projected ?? 0), projectedRecoverable: toCents(b.projectedRecoverable), recognized: toCents(b.recognized ?? 0), recovered: toCents(b.recovered),
        pending: toCents(b.pending), rejected: toCents(b.rejected), difference: toCents(b.difference ?? 0), contributions: toCents(b.contributions.total),
        gap: toCents(Number((b.gap as { totalGap?: number | null } | null)?.totalGap ?? 0)), gapCap: toCents(Number((b.gap as { capGap?: number } | null)?.capGap ?? 0)),
        gapCovered: toCents(Number((b.gap as { covered?: number } | null)?.covered ?? 0)), contributionsPending: toCents(b.contributions.pendingPayment.total),
      };
      const dueDate = addDays(firstRecognition ? DAY(firstRecognition) : l.endDate, dueDays);
      const base = { leaveId: l.id, employeeId: l.employeeId, dims, dueDate };
      if (basis !== 'RECEPCION') {
        facts.push({ ...base, date: basis === 'LICENCIA' ? dayOfDate(l.startDate) : firstRecognition, cents, target: toCents(b.target), days: l.days });
        continue;
      }
      // Base de recepción del dinero: lo recuperado se reparte por fecha de recepción (la del reintegro
      // si es una asignación; los reversos en la fecha del movimiento original); el resto de las medidas
      // se imputa a la última recepción (o "sin fecha" si aún no se recibe dinero).
      const dateOf = new Map(entries.map((e) => [e.id, dayOfDate(e.reimbursement?.receiptDate ?? e.entryDate)]));
      const byDate = new Map<string, number>();
      for (const e of entries.filter((x) => x.type === 'RECUPERACION' || x.type === 'REGULARIZACION')) {
        const d = e.reversesId ? dateOf.get(e.reversesId) ?? dateOf.get(e.id)! : dateOf.get(e.id)!;
        byDate.set(d, (byDate.get(d) ?? 0) + toCents(num(e.amount)));
      }
      const dates = [...byDate.entries()].filter(([, c]) => c !== 0).map(([d]) => d).sort();
      const last = dates.at(-1) ?? null;
      const rest = { ...cents, recovered: cents.recovered - dates.reduce((a, d) => a + byDate.get(d)!, 0) };
      facts.push({ ...base, date: last, cents: rest, target: toCents(b.target), days: l.days });
      for (const d of dates) facts.push({ ...base, date: d, cents: { ...Object.fromEntries(AMOUNT_MEASURES.map((m) => [m, 0])) as Fact['cents'], recovered: byDate.get(d)! }, target: 0, days: 0 });
    }
    return facts;
  }

  private inRange = (f: Fact, from?: string, to?: string) => (!from && !to) || (!!f.date && (!from || f.date >= from) && (!to || f.date <= to));

  async cube(q: CubeQuery, user: AuthenticatedUser) {
    const dims = (q.dimensions ? q.dimensions.split(',') : ['institution']).map((d) => d.trim()).filter(Boolean) as CubeDimension[];
    if (dims.length > 5) throw new BadRequestException('Máximo cinco dimensiones');
    const basis = (q.dateBasis ?? 'LICENCIA') as DateBasis, dueDays = q.dueDays ?? 30, asOf = q.asOf ?? dayOfDate(new Date());
    const all = await this.facts(q, user, basis, dueDays);
    const opts = { dimensions: dims, granularity: q.granularity ?? 'month', asOf, sort: q.sort, dir: q.dir } as const;
    const root = aggregate(all.filter((f) => this.inRange(f, q.from, q.to)), opts);
    if (q.compareFrom || q.compareTo) compare(root, aggregate(all.filter((f) => this.inRange(f, q.compareFrom, q.compareTo)), opts));
    // Conciliación de cabeceras (ingresos recibidos vs. asignados) del mismo alcance y período de recepción.
    const headers = await this.list({ legalEntityId: q.legalEntityId, institutionType: q.institutionType, from: basis === 'RECEPCION' ? q.from : undefined, to: basis === 'RECEPCION' ? q.to : undefined }, user);
    const live = headers.filter((h) => h.status !== 'ANULADO');
    const reimbursements = { count: live.length, received: r2(live.reduce((a, h) => a + h.amount, 0)), allocated: r2(live.reduce((a, h) => a + h.allocated, 0)), unallocated: r2(live.reduce((a, h) => a + h.unallocated, 0)),
      inReconciliation: live.filter((h) => h.status === 'EN_CONCILIACION' || h.status === 'SIN_ASIGNAR').length };
    return { dimensions: dims, dateBasis: basis, granularity: opts.granularity, asOf, dueDays, from: q.from ?? null, to: q.to ?? null, compareFrom: q.compareFrom ?? null, compareTo: q.compareTo ?? null,
      reconciled: reconciles(root), reimbursements, root };
  }

  /** Exportación del cubo (Excel o CSV): una fila por nodo (total, subtotales y detalle). */
  async export(q: CubeQuery, user: AuthenticatedUser, format: 'xlsx' | 'csv') {
    const c = await this.cube(q, user);
    const measures = [...AMOUNT_MEASURES, 'target', 'days', 'licences', 'employees', 'recoveryPct'] as const;
    const header = ['Nivel', 'Tipo', ...c.dimensions.map((d) => DIM_LABEL[d]), ...measures.map((m) => MEASURE_LABEL[m]), ...AGING_BUCKETS.map((b) => `Antigüedad ${AGING_LABEL[b]}`),
      ...(c.compareFrom || c.compareTo ? AMOUNT_MEASURES.map((m) => `Δ ${MEASURE_LABEL[m]}`) : [])];
    const rows = flatten(c.root, c.dimensions).map(({ level, kind, path, node }: { level: number; kind: string; path: string[]; node: CubeNode }) => [
      level, kind, ...c.dimensions.map((_, i) => path[i] ?? (i === 0 && level === 0 ? 'Total general' : '')),
      ...measures.map((m) => node.measures[m] ?? null), ...AGING_BUCKETS.map((b) => node.measures.aging[b]),
      ...(c.compareFrom || c.compareTo ? AMOUNT_MEASURES.map((m) => node.delta?.[m] ?? null) : []),
    ]);
    const params = [['Parámetro', 'Valor'], ['Base de fecha', c.dateBasis], ['Desde', c.from ?? ''], ['Hasta', c.to ?? ''], ['Granularidad', c.granularity], ['Fecha de corte (antigüedad)', c.asOf],
      ['Vencimiento (días desde reconocimiento o término)', c.dueDays], ['Conciliación detalle = subtotales = total', c.reconciled ? 'SÍ' : 'NO'], ['Reintegros recibidos', c.reimbursements.received], ['Asignados', c.reimbursements.allocated], ['Por conciliar', c.reimbursements.unallocated]];
    if (format === 'csv') {
      const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      return { body: Buffer.from('﻿' + [header, ...rows].map((r) => r.map(esc).join(';')).join('\r\n'), 'utf8'), type: 'text/csv; charset=utf-8', name: 'reintegros_institucionales.csv' };
    }
    return { body: workbook([{ name: 'Cubo', rows: [header, ...rows] }, { name: 'Parámetros', rows: params }]), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'reintegros_institucionales.xlsx' };
  }
}
