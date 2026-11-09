/** Agente Auditor de retenciones judiciales: detecta, documenta y comunica. Solo lectura. */
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

export interface JudicialFinding { code: string; severity: 'ALTA' | 'MEDIA' | 'BAJA' | 'INFO'; title: string; detail: string; employeeId?: string | null; reference?: string | null; recommendation: string }

const D = (v: Prisma.Decimal | number | string) => new Prisma.Decimal(v);
const period = (d = new Date()) => d.toISOString().slice(0, 7);

/** Liquidaciones vigentes por obligación y período: la base común de control y conciliación. */
export async function currentApplications(db: PrismaService, where: Prisma.RjApplicationWhereInput = {}) {
  const rows = await db.rjApplication.findMany({ where, orderBy: { createdAt: 'asc' } });
  const results = rows.length ? await db.payrollResult.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.payrollResultId))] } }, select: { id: true, status: true, isCurrent: true } }) : [];
  const state = new Map(results.map((r) => [r.id, r]));
  return rows.filter((r) => state.get(r.payrollResultId)?.isCurrent).map((r) => ({ ...r, resultStatus: state.get(r.payrollResultId)!.status }));
}

export async function judicialFindings(db: PrismaService, legalEntityId: string | null): Promise<JudicialFinding[]> {
  const out: JudicialFinding[] = [];
  const orders = await db.rjOrder.findMany({ where: legalEntityId ? { legalEntityId } : {}, include: { resolutions: true } });
  if (!orders.length) return out;
  const ref = (o: { number: number }) => `RJ-${o.number}`;
  const orderIds = orders.map((o) => o.id);
  const [apps, payments, beneficiaries, accounts, allMoves, accruals] = await Promise.all([
    currentApplications(db, { orderId: { in: orderIds } }),
    db.rjPayment.findMany({ where: { orderId: { in: orderIds } } }),
    db.rjBeneficiary.findMany({ where: { orderId: { in: orderIds } } }),
    db.rjAccount.findMany({ where: { orderId: { in: orderIds } } }),
    db.rjPaymentMovement.findMany({ where: { paymentId: { in: (await db.rjPayment.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } })).map((x) => x.id) } } }),
    db.rjAccrual.findMany({ where: { orderId: { in: orderIds } } }),
  ]);
  const add = (o: { number: number; employeeId: string }, code: string, severity: JudicialFinding['severity'], title: string, detail: string, recommendation: string) =>
    out.push({ code, severity, title: `${ref(o)}: ${title}`, detail, employeeId: o.employeeId, reference: ref(o), recommendation });
  const current = period();
  const contracts = await db.contract.findMany({ where: { employeeId: { in: orders.map((o) => o.employeeId) } }, select: { employeeId: true, endDate: true } });
  const today = new Date();
  const closed = await db.payrollProcess.findMany({ where: { status: 'CLOSED', ...(legalEntityId ? { legalEntityId } : {}) }, select: { payrollPeriod: { select: { year: true, month: true } } } });
  const closedPeriods = new Set(closed.map((c) => `${c.payrollPeriod.year}-${String(c.payrollPeriod.month).padStart(2, '0')}`));

  for (const o of orders) {
    const mine = apps.filter((a) => a.orderId === o.id);
    const approved = o.resolutions.filter((r) => r.status === 'APROBADA');
    for (const r of o.resolutions.filter((x) => x.status !== 'RECHAZADA' && !x.documentId)) add(o, 'RJ_SIN_RESPALDO', 'ALTA', 'resolución sin respaldo', `Versión ${r.version} sin documento habilitante.`, 'Adjuntar y verificar la resolución; no puede activarse sin ella.');
    if (o.status === 'VIGENTE' && !mine.some((a) => a.periodKey === current) && approved.some((r) => r.firstPayrollPeriod <= current)) add(o, 'RJ_VIGENTE_NO_APLICADA', 'ALTA', 'obligación vigente no aplicada a nómina', `Sin descuento registrado en ${current}.`, 'Verificar la integración a la Clase de Datos y el cálculo del período.');
    const byPeriod = new Map<string, typeof mine>();
    for (const a of mine) byPeriod.set(a.periodKey, [...(byPeriod.get(a.periodKey) ?? []), a]);
    for (const [p, list] of byPeriod) {
      const regular = list.filter((a) => a.resultType === 'REGULAR');
      if (regular.length > 1) add(o, 'RJ_DESCUENTO_DUPLICADO', 'ALTA', 'descuento duplicado', `${regular.length} descuentos regulares vigentes en ${p}.`, 'Revisar los procesos de nómina del período.');
      const applied = list.reduce((s, a) => s.plus(a.applied), D(0));
      const ordered = regular[0]?.ordered;
      if (ordered && !applied.equals(ordered)) add(o, 'RJ_DIFERENCIA_ORDEN', regular[0].shortfall?.greaterThan(0) ? 'MEDIA' : 'ALTA', 'diferencia entre orden y descuento', `${p}: ordenado ${ordered.toFixed(0)}, descontado ${applied.toFixed(0)}.`, 'Documentar la insuficiencia o corregir mediante nómina de corrección.');
      const version = approved.find((r) => r.id === regular[0]?.resolutionId);
      if (regular[0]?.resolutionId && !version) add(o, 'RJ_VERSION_NO_APROBADA', 'ALTA', 'descuento con versión no aprobada', `${p}: la versión aplicada no consta aprobada.`, 'Revisar el origen del descuento.');
      if (version && version.modality?.startsWith('PORCENTAJE') && regular[0].rate && !D(version.value!).equals(regular[0].rate)) add(o, 'RJ_PORCENTAJE_INCONSISTENTE', 'ALTA', 'porcentaje inconsistente', `${p}: aplicado ${regular[0].rate.toString()} %, ordenado ${version.value!.toString()} %.`, 'Revisar la versión integrada.');
      if (version && version.modality === 'MONTO_FIJO' && ordered && !D(version.value!).toDecimalPlaces(0).equals(ordered)) add(o, 'RJ_MONTO_INCONSISTENTE', 'ALTA', 'monto inconsistente', `${p}: ordenado en cálculo ${ordered.toFixed(0)}, resolución ${version.value!.toString()}.`, 'Revisar la versión integrada.');
      const finalApplied = list.filter((a) => a.resultStatus === 'FINAL').reduce((s, a) => s.plus(a.applied), D(0));
      if (finalApplied.greaterThan(0)) {
        const periodPayments = payments.filter((x) => x.periodKey === p && x.orderId === o.id);
        const paid = periodPayments.reduce((s, x) => s.plus(x.paidAmount), D(0));
        const conciliated = periodPayments.reduce((s, x) => s.plus(x.conciliatedAmount), D(0));
        if (paid.greaterThan(finalApplied)) add(o, 'RJ_PAGO_DUPLICADO', 'ALTA', 'pagos superiores a lo descontado', `${p}: pagado ${paid.toFixed(0)}, descontado ${finalApplied.toFixed(0)}.`, 'Revisar posible pago duplicado y gestionar su recuperación.');
        if (paid.greaterThan(0) && !conciliated.equals(finalApplied)) add(o, 'RJ_DIFERENCIA_CONCILIADO', 'ALTA', 'diferencia entre descontado y conciliado', `${p}: descontado ${finalApplied.toFixed(0)}, conciliado ${conciliated.toFixed(0)}.`, 'Completar el pago y conciliarlo contra cartola.');
        if (paid.lessThan(finalApplied) && closedPeriods.has(p)) add(o, 'RJ_PENDIENTE_CIERRE', 'ALTA', 'obligación pendiente con nómina cerrada', `${p}: saldo sin pagar ${finalApplied.minus(paid).toFixed(0)}.`, 'Gestionar el pago pendiente.');
        const booked = accruals.filter((x) => x.periodKey === p && x.orderId === o.id).reduce((s, x) => s.plus(x.amount), D(0));
        if (paid.lessThan(finalApplied)) add(o, 'RJ_RETENCION_SIN_PAGO', 'ALTA', 'retención sin pago', `${p}: descontado ${finalApplied.toFixed(0)}, transferido ${paid.toFixed(0)}.`, 'Preparar el pago al destinatario; descontar no cumple la orden.');
        if (!booked.equals(finalApplied) || (paid.greaterThan(0) && !paid.equals(finalApplied))) add(o, 'RJ_DIFERENCIA_AREAS', 'ALTA', 'diferencia entre Nómina, Tesorería y Contabilidad', `${p}: nómina ${finalApplied.toFixed(0)}, registro contable ${booked.toFixed(0)}, tesorería ${paid.toFixed(0)}.`, 'Conciliar las tres fuentes.');
      }
      const last = [...o.resolutions].filter((r) => r.status === 'APROBADA' && (r.kind === 'SUSPENSION' || r.kind === 'CESE') && r.firstPayrollPeriod <= p).sort((a, b) => b.version - a.version)[0];
      if (last && !approved.some((r) => r.version > last.version && r.firstPayrollPeriod <= p && r.kind !== 'SUSPENSION' && r.kind !== 'CESE') && applied.greaterThan(0)) add(o, 'RJ_APLICADA_SIN_VIGENCIA', 'ALTA', 'orden aplicada sin vigencia', `${p}: descuento posterior a ${last.kind.toLowerCase()} de la versión ${last.version}.`, 'Corregir mediante nómina de corrección y devolver lo descontado.');
    }
    for (const a of mine) {
      const v = approved.find((r) => r.id === a.resolutionId);
      if (v?.validTo && `${a.periodKey}-01` > v.validTo.toISOString().slice(0, 10)) add(o, 'RJ_APLICADA_VENCIDA', 'ALTA', 'orden vencida aplicada', `${a.periodKey}: versión ${v.version} venció.`, 'Revisar vigencia y corregir si corresponde.');
    }
    const myBeneficiaries = beneficiaries.filter((b) => b.orderId === o.id), myAccounts = accounts.filter((a) => a.orderId === o.id), myPayments = payments.filter((x) => x.orderId === o.id);
    if (o.status === 'VIGENTE' && !myBeneficiaries.some((b) => b.status === 'ACTIVO')) add(o, 'RJ_SIN_DESTINATARIO', 'ALTA', 'obligación sin destinatario autorizado', 'No hay destinatario aprobado.', 'Registrar y aprobar el destinatario según la resolución.');
    for (const a of myAccounts) {
      if (['REGISTRADA', 'REVISADA', 'ACTIVA'].includes(a.status) && !a.documentId) add(o, 'RJ_CUENTA_SIN_RESPALDO', 'ALTA', 'cuenta sin respaldo suficiente', `Medio C-${a.number} sin documento.`, 'Adjuntar el respaldo judicial.');
      if (['REGISTRADA', 'REVISADA'].includes(a.status)) add(o, a.replacesId ? 'RJ_CUENTA_MODIFICADA_SIN_APROBAR' : 'RJ_CUENTA_SIN_APROBAR', 'ALTA', a.replacesId ? 'modificación de cuenta sin aprobación' : 'cuenta sin aprobación', `Medio C-${a.number} en estado ${a.status}.`, 'Completar revisión y aprobación por personas distintas.');
    }
    for (const x of myPayments) {
      const moves = allMoves.filter((m) => m.paymentId === x.id);
      if (x.status === 'RECHAZADA') add(o, 'RJ_TRANSFERENCIA_RECHAZADA', 'ALTA', 'transferencia rechazada', `Pago ${x.number} (${x.periodKey}): saldo ${x.amount.minus(x.paidAmount).toFixed(0)}.`, 'Corregir la causa y generar una nueva instrucción.');
      const acc = myAccounts.find((a) => a.id === x.accountId);
      if (acc && acc.status !== 'ACTIVA' && ['PREPARADA', 'REVISADA', 'AUTORIZADA', 'ENVIADA', 'PARCIAL'].includes(x.status)) add(o, 'RJ_PAGO_CUENTA_INACTIVA', 'ALTA', 'pago a cuenta sustituida o inactiva', `Pago ${x.number} apunta al medio C-${acc.number} (${acc.status}).`, 'Anular y preparar el pago con el medio vigente.');
      if (['PAGADA', 'PARCIAL', 'CONCILIADA'].includes(x.status) && moves.some((m) => m.kind === 'PAGO' && !m.documentId)) add(o, 'RJ_SIN_COMPROBANTE', 'ALTA', 'comprobante bancario inexistente', `Pago ${x.number} sin comprobante.`, 'Incorporar el comprobante.');
      if (x.dueDate && x.dueDate < today && !['CONCILIADA', 'ANULADA'].includes(x.status)) add(o, 'RJ_PLAZO_VENCIDO', 'ALTA', 'vencimiento del plazo judicial de pago', `Pago ${x.number} venció el ${x.dueDate.toISOString().slice(0, 10)}.`, 'Regularizar el pago e informar según corresponda.');
    }
    if (['VIGENTE', 'SUSPENDIDA'].includes(o.status)) {
      const own = contracts.filter((c) => c.employeeId === o.employeeId);
      if (own.length && own.every((c) => c.endDate && c.endDate < today)) add(o, 'RJ_FINIQUITO_PENDIENTE', 'ALTA', 'término de contrato con obligación pendiente', 'Todos los contratos terminaron y la obligación sigue vigente. GPR no tiene módulo de finiquitos.', 'Revisar retención sobre indemnizaciones y comunicar al tribunal; la obligación no cesa automáticamente.');
    }
  }
  return out;
}
