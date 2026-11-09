import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { classify, releaseVerificationOk, requirements, taxDates, taxReviewCause, verificationStale } from './hon-rules.js';
import { RETENTION_CODE } from './hon-constants.js';

type Db = PrismaService | Prisma.TransactionClient;
export const OBLIGATION_INCLUDE = { contract: true, invoices: { where: { status: 'ACTIVA' } }, reports: { where: { status: 'ACTIVO' } }, receptions: { orderBy: { createdAt: 'desc' as const }, take: 1 }, extras: { where: { status: { in: ['PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO'] } } } } satisfies Prisma.HonObligationInclude;
export type LoadedObligation = Prisma.HonObligationGetPayload<{ include: typeof OBLIGATION_INCLUDE }>;

const DEAD = ['RECHAZADA', 'DEVUELTA', 'ANULADA'];

/** Estado real de cada obligación: requisitos, transferencias, pago extraordinario, causas y saldo pendiente. */
const invoiceIdsOf = (rows: LoadedObligation[]) => rows.flatMap((o) => o.invoices.map((i) => i.id));

export async function describeObligations(db: Db, rows: LoadedObligation[], overridePayment: Date | null = null) {
  const transfers = rows.length ? await db.bankTransfer.findMany({ where: { sourceKey: { in: rows.map((o) => `HON:${o.id}`) } }, select: { sourceKey: true, status: true, amount: true, batchId: true, id: true, createdAt: true, executedOn: true, batch: { select: { paymentDate: true } } } }) : [];
  const today = new Date(`${todayDay()}T00:00:00.000Z`);
  const params = rows.length ? await db.legalParameter.findMany({ where: { parameterCode: RETENTION_CODE, status: 'APPROVED', isExample: false }, select: { numericValue: true, effectiveFrom: true, effectiveTo: true } }) : [];
  const rateAt = (d: Date) => params.find((p) => p.effectiveFrom <= d && (!p.effectiveTo || p.effectiveTo >= d))?.numericValue ?? null;
  const reviews = invoiceIdsOf(rows).length ? await db.honTaxReview.findMany({ where: { invoiceId: { in: invoiceIdsOf(rows) } } }) : [];
  const invoices = rows.flatMap((o) => o.invoices.map((i) => i.id));
  const [verifications, configs, payrolls] = rows.length ? await Promise.all([
    db.honInvoiceVerification.findMany({ where: { invoiceId: { in: invoices } }, orderBy: { verifiedOn: 'asc' } }),
    db.honConfig.findMany({ where: { legalEntityId: { in: [...new Set(rows.map((o) => o.legalEntityId))] } } }),
    db.honPayroll.findMany({ where: { legalEntityId: { in: [...new Set(rows.map((o) => o.legalEntityId))] }, periodKey: { in: [...new Set(rows.map((o) => o.periodKey))] } } }),
  ]) : [[], [], []];
  const docIds = [...new Set(rows.flatMap((o) => [o.contract.documentId, o.invoices[0]?.documentId, o.invoices[0]?.validationDocId, o.reports[0]?.documentId, o.receptions[0]?.evidenceDocId].filter((x): x is string => !!x)))];
  const docs = new Map((docIds.length ? await db.employeeDocument.findMany({ where: { id: { in: docIds } }, select: { id: true, status: true } }) : []).map((d) => [d.id, d.status]));
  return rows.map((o) => {
    const mine = transfers.filter((t) => t.sourceKey === `HON:${o.id}`);
    const statuses = mine.map((t) => t.status);
    const reqs = requirements({ periodKey: o.periodKey, contract: o.contract, invoice: o.invoices[0] ?? null, report: o.reports[0] ?? null, reception: o.receptions[0] ?? null });
    const inv = o.invoices[0] ?? null;
    const history = inv ? verifications.filter((v) => v.invoiceId === inv.id) : [];
    const last = history.at(-1) ?? null;
    const days = configs.find((c) => c.legalEntityId === o.legalEntityId)?.revalidationDays ?? 5;
    const stale = o.status === 'HABILITADA' && verificationStale(last?.verifiedOn ?? null, days, today);
    const annulled = [o.contract.documentId, inv?.documentId, inv?.validationDocId, o.reports[0]?.documentId, o.receptions[0]?.evidenceDocId].filter((x): x is string => !!x).some((d) => docs.get(d) !== 'VIGENTE');
    const payment = payrolls.find((p) => p.legalEntityId === o.legalEntityId && p.periodKey === o.periodKey)?.paymentDate.toISOString().slice(0, 10) ?? null;
    const paidT = mine.find((t) => ['EJECUTADA', 'CONCILIADA'].includes(t.status));
    const effective = paidT ? paidT.executedOn ?? paidT.batch.paymentDate : null;
    const paymentRef = effective ?? overridePayment ?? (mine.filter((t) => !DEAD.includes(t.status)).at(-1)?.batch.paymentDate) ?? (payment ? new Date(`${payment}T00:00:00.000Z`) : null);
    const reviewCause = inv ? taxReviewCause({ gross: inv.grossAmount, retained: inv.retentionAmount, issueDate: inv.issueDate }, rateAt, paymentRef) : null;
    const review = inv ? reviews.find((r) => r.invoiceId === inv.id) ?? null : null;
    const pendingReview = reviewCause && (!review || review.cause !== reviewCause) && !paidT ? reviewCause : null;
    const blockCause = pendingReview ? `Requiere revisión tributaria: ${pendingReview}` : annulled ? 'Un documento de respaldo fue anulado o dejó de estar vigente' : stale ? `Debe revalidar la boleta ante el SII (plazo: ${days} días)` : null;
    const extra = o.extras[0] ?? null;
    // Un extraordinario aprobado cuyas transferencias fracasaron deja la obligación disponible otra vez.
    const extraActive = !!extra && !(extra.status === 'APROBADO' && mine.length > 0 && statuses.every((s) => DEAD.includes(s)) && mine.every((t) => t.createdAt >= extra.createdAt));
    const c = classify({ status: o.status, requirements: reqs, transfers: statuses, extraActive, extraCause: extra ? `Pago extraordinario N° ${extra.number} en trámite` : null, net: o.netAmount, blockCause });
    const sum = (f: (s: string) => boolean) => mine.filter((t) => f(t.status)).reduce((s, t) => s.plus(t.amount), new Prisma.Decimal(0));
    const paid = sum((s) => s === 'EJECUTADA' || s === 'CONCILIADA');
    const inProcess = sum((s) => ['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA'].includes(s));
    return { verifications: history, lastVerification: last, lastVerifiedOn: last?.verifiedOn ?? null, reviewCause: pendingReview, review, dates: taxDates({ periodKey: o.periodKey, issue: inv?.issueDate ?? null, scheduled: payment, effective }), blockCause, obligation: o, requirements: reqs, state: c.state, causes: c.causes, extra, extraActive, paid, inProcess, balance: o.netAmount ? o.netAmount.minus(paid).minus(inProcess) : null };
  });
}

export const loadObligations = (db: Db, where: Prisma.HonObligationWhereInput) => db.honObligation.findMany({ where, include: OBLIGATION_INCLUDE, orderBy: { number: 'asc' } });

/** Pagos que un lote bancario puede incluir: nómina mensual o un pago extraordinario aprobado. */
export async function honorariosSources(db: PrismaService, sourceId: string) {
  const nomina = await db.honPayroll.findUnique({ where: { id: sourceId } });
  if (nomina) {
    const rows = await describeObligations(db, await loadObligations(db, { legalEntityId: nomina.legalEntityId, periodKey: nomina.periodKey, status: { not: 'ANULADA' } }));
    const judicial = new Set((await db.rjOrder.findMany({ where: { appliesToFees: true, status: 'VIGENTE', employeeId: { in: rows.map((r) => r.obligation.employeeId) } }, select: { employeeId: true } })).map((o) => o.employeeId));
    return { legalEntityId: nomina.legalEntityId, label: `HON${nomina.number}`, items: rows.filter((r) => r.state === 'HABILITADA' && !judicial.has(r.obligation.employeeId)).map(toItem), excluded: [...rows.filter((r) => r.state !== 'HABILITADA' && r.state !== 'PAGADA').map((r) => ({ employeeId: r.obligation.employeeId, reason: `${r.state}: ${r.causes.join('; ')}`.slice(0, 300) })), ...rows.filter((r) => r.state === 'HABILITADA' && judicial.has(r.obligation.employeeId)).map((r) => ({ employeeId: r.obligation.employeeId, reason: 'Retención judicial sobre honorarios: pago detenido hasta la revisión jurídica' }))] };
  }
  const extra = await db.honExtra.findUnique({ where: { id: sourceId } });
  if (!extra) return null;
  if (extra.status !== 'APROBADO') return { legalEntityId: extra.legalEntityId, label: '', items: [], excluded: [], error: 'El pago extraordinario aún no tiene sus dos autorizaciones' };
  const [row] = await describeObligations(db, await loadObligations(db, { id: extra.obligationId }));
  const payable = row.obligation.status === 'HABILITADA' && row.requirements.every((r) => r.ok) && !row.blockCause && row.state === 'EN_PAGO' && row.inProcess.isZero();
  return { legalEntityId: extra.legalEntityId, label: `HONX${extra.number}`, items: payable ? [toItem(row)] : [], excluded: payable ? [] : [{ employeeId: row.obligation.employeeId, reason: `${row.state}: ${row.causes.join('; ') || 'ya pagada'}` }] };
}

const toItem = (r: Awaited<ReturnType<typeof describeObligations>>[number]) => ({ key: `HON:${r.obligation.id}`, employeeId: r.obligation.employeeId, amount: r.obligation.netAmount!, payrollResultId: null });

/** Última barrera antes de autorizar el pago: los cuatro requisitos, documentos, revisión tributaria y comprobación SII del momento. */
export async function honorariosReleaseErrors(db: PrismaService, keys: string[], since: Date, paymentDate: Date) {
  const rows = await describeObligations(db, await loadObligations(db, { id: { in: keys.map((k) => k.slice(4)) } }), paymentDate);
  const today = todayDay();
  return rows.flatMap((r) => {
    const e = [...r.requirements.filter((x) => !x.ok).map((x) => x.cause!), ...(r.reviewCause ? [`Requiere revisión tributaria: ${r.reviewCause}`] : []), ...(r.blockCause && !r.reviewCause && !/revalidar/.test(r.blockCause) ? [r.blockCause] : []), ...(releaseVerificationOk(r.lastVerification, today, since) ? [] : ['Falta comprobar hoy la boleta ante el SII, después de generar el lote']), ...(r.obligation.invoices[0] && r.obligation.netAmount?.equals(r.obligation.invoices[0].netAmount) ? [] : ['El líquido no coincide con la boleta'])];
    return e.map((m) => `Obligación N° ${r.obligation.number}: ${m}`);
  });
}
