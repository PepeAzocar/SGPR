/**
 * Integración de las retenciones judiciales con el motor (dentro de CT-09, después de cotizaciones,
 * impuesto y fórmulas POST, y antes de los totales). Lee SOLO la Clase de Datos RETENCION_JUDICIAL.
 */
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { DataClassReader, DataReading } from '../payroll-data/data-class-reader.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AlgorithmRun } from '../payroll-engine/algorithm.js';
import { Dec, type Decimal, type OutLine } from '../payroll-run/calculation-types.js';
import { CONCEPT_OF, computeRetentions, isJudicialConcept, type BaseCode, type Modality, type OrderType, type RetentionOrder } from './rj-rules.js';

type Reading = DataReading & { instanceKey: string | null };
const AF_CODES = new Set(['ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA']);
const ITEMS = ['RJU.VALOR', 'RJU.TIPO', 'RJU.MODALIDAD', 'RJU.BASE', 'RJU.RESOLUCION', 'RJU.EMPRESA', 'RJU.CONTRATO', 'RJU.DESTINATARIO', 'RJU.CUOTAS'] as const;

export const SEIZURE_PARAMETER = 'RJ_INEMBARGABLE_UF';

async function read(reader: DataClassReader, code: string, ctx: AlgorithmRun['ctx']): Promise<Reading[]> {
  try {
    return await reader.instances(code, { employeeId: ctx.employeeId }, ctx.period.end, ctx.period.end, ctx.asOf);
  } catch (e) {
    if (e instanceof NotFoundException) return []; // Base anterior a la migración del módulo.
    throw e;
  }
}

export async function applyJudicialRetentions(deps: { prisma: PrismaService; reader: DataClassReader }, run: AlgorithmRun, earningCodes: Set<string>) {
  const { ctx, state, params } = run;
  if (ctx.simulation) return;
  const all = await Promise.all(ITEMS.map((c) => read(deps.reader, c, ctx)));
  const [values, ...rest] = all;
  if (!values?.length) return;
  const byOrder = (rows: Reading[]) => new Map(rows.map((r) => [r.instanceKey ?? '', r]));
  const [tipo, modalidad, base, resolucion, empresa, contrato, destino, cuotas] = rest.map(byOrder);
  const contractIds = new Set(ctx.contracts.map((c) => c.contractId));
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v.instanceKey ?? '', (counts.get(v.instanceKey ?? '') ?? 0) + 1);
  const orders: RetentionOrder[] = [];
  const recordsOf = new Map<string, string[]>();
  const contractOf = new Map<string, string | null>();
  for (const v of values) {
    const id = v.instanceKey ?? '';
    if (String(empresa.get(id)?.value.value ?? '') !== ctx.process.legalEntityId) continue;
    const ct = String(contrato.get(id)?.value.value ?? '-');
    if (ct !== '-' && !contractIds.has(ct)) continue;
    const [resolutionId, version, resolutionDate, number] = String(resolucion.get(id)?.value.value ?? '').split('|');
    const [inst, firstPeriod] = String(cuotas.get(id)?.value.value ?? '-|').split('|');
    const baseText = String(base.get(id)?.value.value ?? '-');
    orders.push({
      orderId: id, number: Number(number), type: tipo.get(id)?.value.value as OrderType, modality: modalidad.get(id)?.value.value as Modality, value: new Dec(String(v.value.value)),
      baseCode: baseText === '-' ? null : (baseText as BaseCode), resolutionId, version: Number(version), resolutionDate, payeeId: String(destino.get(id)?.value.value ?? '-') === '-' ? null : String(destino.get(id)!.value.value),
      installments: inst === '-' ? null : Number(inst), firstPeriod: firstPeriod || null,
    });
    recordsOf.set(id, [v, tipo.get(id), modalidad.get(id), base.get(id), resolucion.get(id)].filter(Boolean).map((x) => x!.recordId));
    contractOf.set(id, ct === '-' ? null : ct);
  }
  if (!orders.length) return;

  const worker = state.lines.filter((l) => !l.employerCost && !l.informative);
  const sum = (ls: OutLine[]) => ls.reduce<Decimal>((s, l) => s.plus(l.amount), new Dec(0));
  // Dudoso jurídicamente y declarado para validación: la asignación familiar queda fuera de la base.
  const totalHaberes = sum(worker.filter((l) => earningCodes.has(l.conceptCode) && !AF_CODES.has(l.conceptCode)));
  const legal = ['AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC', 'IMPUESTO_UNICO'];
  const bases = { totalHaberes, imponible: state.values.get('IMPONIBLE') ?? new Dec(0), tributable: state.values.get('BASE_TRIBUTABLE') ?? new Dec(0), legalDeductions: sum(worker.filter((l) => legal.includes(l.conceptCode))) };
  const utm = orders.some((o) => o.modality === 'UTM') ? await params.required('UTM', ctx.period.end, 'Retención judicial en UTM') : null;
  let seizureExemptAmount: Decimal | null = null;
  if (orders.some((o) => o.type === 'EMBARGO')) {
    const [uf, exempt] = await Promise.all([params.required('UF', ctx.period.end, 'Límite de embargo'), params.required(SEIZURE_PARAMETER, ctx.period.end, 'Límite de embargo (por validar jurídicamente)')]);
    seizureExemptAmount = uf && exempt ? uf.times(exempt) : null;
  }
  const period = `${ctx.period.year}-${String(ctx.period.month).padStart(2, '0')}`;
  const outcome = computeRetentions({ orders, bases, utm, seizureExemptAmount, period });
  for (const b of outcome.blocks) params.block(b);
  const primary = state.contracts.find((c) => c.isPrimary)?.contractId ?? null;
  for (const r of outcome.results) {
    if (r.applied.lessThanOrEqualTo(0)) { state.notes.push(`RJ-${r.number}: sin descuento en el período (remuneración insuficiente)`); continue; }
    const concept = CONCEPT_OF[r.type];
    state.lines.push({
      conceptCode: concept.code, amount: r.applied, contractId: contractOf.get(r.orderId) ?? primary, origin: 'SYSTEM_CALCULATION', sourceRecordId: r.orderId,
      displayName: orders.length > 1 ? `${concept.name} (N° ${r.number})` : concept.name,
      judicial: { resolutionId: r.resolutionId, version: r.version, ordered: r.ordered, shortfall: r.shortfall },
      dataItemCode: 'RJU.VALOR', dataRecordIds: recordsOf.get(r.orderId), base: r.base, rate: r.rate, formula: `${r.formula}${r.limited ? `; ${r.limited}` : ''} — v${r.version}`,
    });
  }
  state.notes.push(...outcome.legalReview);
  if (state.lines.some((l) => l.conceptCode === 'LICENCIA_MEDICA_DIAS')) state.notes.push('Retención judicial con licencia médica en el período: el descuento recae solo en lo que paga el empleador; el subsidio lo paga un tercero (revisar comunicación a la entidad pagadora)');
  state.rules?.set('CT-09', [{ judicial: outcome.results.map((r) => ({ order: `RJ-${r.number}`, version: r.version, ordered: r.ordered.toString(), applied: r.applied.toString(), shortfall: r.shortfall.toString(), base: r.base?.toString() ?? null, rate: r.rate?.toString() ?? null })), legalReview: outcome.legalReview }]);
}

/** Fotografía inalterable por liquidación: una fila por línea judicial, regular o diferencia de corrección. */
export async function recordJudicialApplications(tx: Prisma.TransactionClient, args: { payrollResultId: string; resultType: string; periodStart: string; lines: OutLine[]; payrollRunId?: string; employeeId?: string }) {
  const lines = args.lines.filter((l) => isJudicialConcept(l.conceptCode) && l.sourceRecordId);
  if (!lines.length) return;
  const orderIds = [...new Set(lines.map((l) => l.sourceRecordId!))];
  const [beneficiaries, accounts] = await Promise.all([
    tx.rjBeneficiary.findMany({ where: { orderId: { in: orderIds }, status: 'ACTIVO' }, select: { id: true, orderId: true, number: true, sharePct: true } }),
    tx.rjAccount.findMany({ where: { orderId: { in: orderIds }, status: 'ACTIVA' }, select: { id: true, beneficiaryId: true, modality: true, accountLast4: true } }),
  ]);
  const destination = (orderId: string) => beneficiaries.filter((b) => b.orderId === orderId).map((b) => { const a = accounts.find((x) => x.beneficiaryId === b.id); return { beneficiaryId: b.id, beneficiary: `D-${b.number}`, sharePct: b.sharePct?.toString() ?? null, accountId: a?.id ?? null, modality: a?.modality ?? null, accountMask: a?.accountLast4 ? `•••• ${a.accountLast4}` : null }; });
  await tx.rjApplication.createMany({
    data: lines.map((l) => ({
      payrollResultId: args.payrollResultId, payrollRunId: args.payrollRunId ?? null, employeeId: args.employeeId ?? null, destination: destination(l.sourceRecordId!) as unknown as Prisma.InputJsonValue, orderId: l.sourceRecordId!, resolutionId: l.judicial?.resolutionId ?? null, version: l.judicial?.version ?? null, periodKey: args.periodStart.slice(0, 7), resultType: args.resultType,
      ordered: args.resultType === 'REGULAR' ? l.judicial?.ordered ?? null : null, applied: l.amount, shortfall: args.resultType === 'REGULAR' ? l.judicial?.shortfall ?? null : null,
      baseAmount: l.base ?? null, rate: l.rate ?? null, formula: l.formula?.slice(0, 300) ?? null, parameters: l.parameters?.length ? (l.parameters as unknown as Prisma.InputJsonValue) : undefined,
    })),
  });
}
