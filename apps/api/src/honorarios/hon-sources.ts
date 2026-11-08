import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { classify, requirements, verificationStale, yearChangeWarning } from './hon-rules.js';

type Db = PrismaService | Prisma.TransactionClient;
export const OBLIGATION_INCLUDE = { contract: true, invoices: { where: { status: 'ACTIVA' } }, reports: { where: { status: 'ACTIVO' } }, receptions: { orderBy: { createdAt: 'desc' as const }, take: 1 }, extras: { where: { status: { in: ['PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO'] } } } } satisfies Prisma.HonObligationInclude;
export type LoadedObligation = Prisma.HonObligationGetPayload<{ include: typeof OBLIGATION_INCLUDE }>;

const DEAD = ['RECHAZADA', 'DEVUELTA', 'ANULADA'];

/** Estado real de cada obligación: requisitos, transferencias, pago extraordinario, causas y saldo pendiente. */
export async function describeObligations(db: Db, rows: LoadedObligation[]) {
  const transfers = rows.length ? await db.bankTransfer.findMany({ where: { sourceKey: { in: rows.map((o) => `HON:${o.id}`) } }, select: { sourceKey: true, status: true, amount: true, batchId: true, id: true, createdAt: true } }) : [];
  const today = new Date();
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
    const blockCause = annulled ? 'Un documento de respaldo fue anulado o dejó de estar vigente' : stale ? `Debe revalidar la boleta ante el SII (plazo: ${days} días)` : null;
    const extra = o.extras[0] ?? null;
    // Un extraordinario aprobado cuyas transferencias fracasaron deja la obligación disponible otra vez.
    const extraActive = !!extra && !(extra.status === 'APROBADO' && mine.length > 0 && statuses.every((s) => DEAD.includes(s)) && mine.every((t) => t.createdAt >= extra.createdAt));
    const c = classify({ status: o.status, requirements: reqs, transfers: statuses, extraActive, extraCause: extra ? `Pago extraordinario N° ${extra.number} en trámite` : null, net: o.netAmount, blockCause });
    const sum = (f: (s: string) => boolean) => mine.filter((t) => f(t.status)).reduce((s, t) => s.plus(t.amount), new Prisma.Decimal(0));
    const paid = sum((s) => s === 'EJECUTADA' || s === 'CONCILIADA');
    const inProcess = sum((s) => ['PENDIENTE', 'EN_ARCHIVO', 'CARGADA', 'ACEPTADA'].includes(s));
    return { verifications: history, lastVerifiedOn: last?.verifiedOn ?? null, taxWarning: yearChangeWarning(inv?.issueDate ?? null, payment), blockCause, obligation: o, requirements: reqs, state: c.state, causes: c.causes, extra, extraActive, paid, inProcess, balance: o.netAmount ? o.netAmount.minus(paid).minus(inProcess) : null };
  });
}

export const loadObligations = (db: Db, where: Prisma.HonObligationWhereInput) => db.honObligation.findMany({ where, include: OBLIGATION_INCLUDE, orderBy: { number: 'asc' } });

/** Pagos que un lote bancario puede incluir: nómina mensual o un pago extraordinario aprobado. */
export async function honorariosSources(db: PrismaService, sourceId: string) {
  const nomina = await db.honPayroll.findUnique({ where: { id: sourceId } });
  if (nomina) {
    const rows = await describeObligations(db, await loadObligations(db, { legalEntityId: nomina.legalEntityId, periodKey: nomina.periodKey, status: { not: 'ANULADA' } }));
    return { legalEntityId: nomina.legalEntityId, label: `HON${nomina.number}`, items: rows.filter((r) => r.state === 'HABILITADA').map(toItem), excluded: rows.filter((r) => r.state !== 'HABILITADA' && r.state !== 'PAGADA').map((r) => ({ employeeId: r.obligation.employeeId, reason: `${r.state}: ${r.causes.join('; ')}`.slice(0, 300) })) };
  }
  const extra = await db.honExtra.findUnique({ where: { id: sourceId } });
  if (!extra) return null;
  if (extra.status !== 'APROBADO') return { legalEntityId: extra.legalEntityId, label: '', items: [], excluded: [], error: 'El pago extraordinario aún no tiene sus dos autorizaciones' };
  const [row] = await describeObligations(db, await loadObligations(db, { id: extra.obligationId }));
  const payable = row.obligation.status === 'HABILITADA' && row.requirements.every((r) => r.ok) && !row.blockCause && row.state === 'EN_PAGO' && row.inProcess.isZero();
  return { legalEntityId: extra.legalEntityId, label: `HONX${extra.number}`, items: payable ? [toItem(row)] : [], excluded: payable ? [] : [{ employeeId: row.obligation.employeeId, reason: `${row.state}: ${row.causes.join('; ') || 'ya pagada'}` }] };
}

const toItem = (r: Awaited<ReturnType<typeof describeObligations>>[number]) => ({ key: `HON:${r.obligation.id}`, employeeId: r.obligation.employeeId, amount: r.obligation.netAmount!, payrollResultId: null });

/** Revalidación previa a la liberación del lote: requisitos, documentos, plazo y monto siguen vigentes. */
export async function honorariosReleaseErrors(db: PrismaService, keys: string[]) {
  const ids = keys.map((k) => k.slice(4));
  const rows = await describeObligations(db, await loadObligations(db, { id: { in: ids } }));
  return rows.flatMap((r) => { const e = [...r.requirements.filter((x) => !x.ok).map((x) => x.cause!), ...(r.blockCause ? [r.blockCause] : [])]; return e.map((m) => `Obligación N° ${r.obligation.number}: ${m}`); });
}
