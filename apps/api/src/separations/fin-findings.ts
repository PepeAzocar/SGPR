/** Agente Auditor de desvinculaciones: identifica y comunica. Solo lectura; no corrige ni autoriza. */
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { CalcResult } from './fin-rules.js';

export interface SeparationFinding { code: string; severity: 'ALTA' | 'MEDIA' | 'BAJA' | 'INFO'; title: string; detail: string; employeeId?: string | null; reference?: string | null; recommendation: string }

export async function separationFindings(db: PrismaService, legalEntityId: string | null): Promise<SeparationFinding[]> {
  const out: SeparationFinding[] = [];
  const cases = await db.finCase.findMany({ where: { status: { notIn: ['RECHAZADO'] }, ...(legalEntityId ? { legalEntityId } : {}) } });
  if (!cases.length) return out;
  const ids = cases.map((c) => c.id), w = { where: { caseId: { in: ids } } };
  const [controls, tasks, pensions, calcs, retentions, ratifications, docs, payments, approvals, events] = await Promise.all([db.finControl.findMany(w), db.finTask.findMany(w), db.finPension.findMany(w), db.finCalculation.findMany({ ...w, orderBy: { number: 'asc' } }), db.finRetention.findMany(w), db.finRatification.findMany(w), db.finDocument.findMany(w), db.finPayment.findMany(w), db.finApproval.findMany(w), db.finEvent.findMany({ where: { caseId: { in: ids }, action: 'MODIFICACION' } })]);
  const moves = await db.finPaymentMovement.findMany({ where: { paymentId: { in: payments.map((p) => p.id) } } });
  const orders = await db.rjOrder.findMany({ where: { employeeId: { in: cases.map((c) => c.employeeId) }, status: 'VIGENTE' }, select: { id: true, employeeId: true, number: true } });
  const today = new Date();
  const after: Record<string, number> = { SOLICITADO: 0, EN_REVISION: 1, OBSERVADO: 1, APROBADO: 2, NOTIFICADO: 3, EN_CALCULO: 4, PENDIENTE_RATIFICACION: 5, RATIFICADO: 6, EN_PAGO: 7, CONCILIADO: 8, CERRADO: 9, JUDICIALIZADO: 5 };
  for (const c of cases) {
    const stage = after[c.status] ?? 0;
    const add = (code: string, severity: SeparationFinding['severity'], title: string, detail: string, recommendation: string) => out.push({ code, severity, title: `Expediente ${c.number}: ${title}`, detail, employeeId: c.employeeId, reference: `FIN-${c.number}`, recommendation });
    const mine = <T extends { caseId: string }>(xs: T[]) => xs.filter((x) => x.caseId === c.id);
    if (c.grounds.trim().length < 20) add('FIN_CAUSAL_SIN_FUNDAMENTO', 'ALTA', 'causal sin fundamento', 'Los fundamentos son insuficientes.', 'Completar hechos y fundamentos.');
    for (const x of mine(controls).filter((k) => k.outcome === 'BLOQUEA' && k.code.includes('FUERO') || k.outcome === 'BLOQUEA' && k.code === 'LICENCIA_MEDICA')) add('FIN_RESTRICCION_LEGAL', 'ALTA', 'fuero o restricción legal', x.code, 'No avanzar sin resolver la restricción.');
    if (stage >= 2 && !mine(approvals).some((a) => a.stage === 'SOLICITUD' && a.cycle === c.cycle && a.decision === 'APROBAR')) add('FIN_SIN_AUTORIZACION', 'ALTA', 'falta de autorización', `Ciclo ${c.cycle} sin aprobaciones.`, 'Reingresar a revisión.');
    const aviso = mine(tasks).find((t) => t.kind === 'AVISO_TRABAJADOR' && t.cycle === c.cycle);
    if (aviso && aviso.status !== 'EFECTUADO' && stage >= 3) add('FIN_CARTA_NO_NOTIFICADA', 'ALTA', 'carta no notificada', 'Sin comprobante de envío.', 'Registrar el envío y su comprobante.');
    for (const t of mine(tasks).filter((x) => x.status === 'PENDIENTE' && x.dueDate && x.dueDate < today)) add('FIN_PLAZO_VENCIDO', 'ALTA', `plazo vencido: ${t.kind}`, `Venció el ${t.dueDate!.toISOString().slice(0, 10)}.`, 'Regularizar y escalar.');
    for (const p of mine(pensions)) { if (p.state === 'DEUDA_ACREDITADA') add('FIN_COTIZACIONES_IMPAGAS', 'ALTA', 'cotizaciones declaradas e impagas', `${p.institution} ${p.periodKey}.`, 'Pagar antes de la aprobación final; riesgo de nulidad.'); else if (p.state === 'SIN_EVIDENCIA') add('FIN_COTIZACIONES_SIN_ACREDITAR', 'MEDIA', 'cotizaciones sin acreditar', `${p.institution} ${p.periodKey}: falta certificado; no prueba deuda.`, 'Solicitar el certificado.'); }
    const defs = mine(calcs).filter((x) => x.kind === 'DEFINITIVO' && x.cycle === c.cycle), def = defs[defs.length - 1];
    const res = def?.result as unknown as CalcResult | undefined;
    if (stage >= 4 && !mine(pensions).length) add('FIN_SIN_CONTROL_PREVISIONAL', 'ALTA', 'sin control previsional', 'No hay períodos registrados.', 'Registrar certificados.');
    if (res) {
      const base = Number(res.bases.ultimaRemuneracion), ias = res.lines.find((l) => l.code === 'INDEMNIZACION_ANOS');
      if (ias && base <= 0) add('FIN_BASE_INCORRECTA', 'ALTA', 'base indemnizatoria incorrecta', 'Base no positiva.', 'Revisar la remuneración base.');
      if (!res.lines.some((l) => l.group === 'FERIADO') && c.regime === 'CODIGO_TRABAJO') add('FIN_FERIADO_REVISAR', 'MEDIA', 'feriado sin compensación', 'El cálculo no incluye feriado.', 'Verificar el saldo de feriado.');
      if (res.lines.some((l) => l.group === 'DESCUENTO' && !l.legalBasis)) add('FIN_DESCUENTO_SIN_RESPALDO', 'ALTA', 'descuento sin respaldo', 'Línea sin fundamento.', 'Respaldar o eliminar.');
      if (res.lines.some((l) => /Sujeta a evaluación/.test(l.tax))) add('FIN_TRIBUTARIO_PREVISIONAL', 'MEDIA', 'tratamiento tributario por revisar', 'Indemnización convencional o voluntaria.', 'Confirmar el tratamiento.');
    }
    const alimony = orders.filter((o) => o.employeeId === c.employeeId && !mine(retentions).some((r) => r.orderId === o.id));
    if (stage >= 4 && alimony.length) add('FIN_RETENCION_OMITIDA', 'ALTA', 'retención judicial omitida', alimony.map((o) => `RJ-${o.number}`).join(', '), 'Determinar la retención sobre el finiquito.');
    const rat = mine(ratifications).filter((r) => r.cycle === c.cycle);
    if (stage >= 6 && c.status !== 'JUDICIALIZADO' && !rat.some((r) => ['ACEPTADO', 'CON_RESERVA', 'NO_EXIGIBLE'].includes(r.result))) add('FIN_NO_RATIFICADO', 'ALTA', 'finiquito no ratificado', 'Sin evidencia de ratificación.', 'Registrar la ratificación.');
    if (rat.some((r) => r.result === 'CON_RESERVA') || c.status === 'JUDICIALIZADO') add('FIN_JUDICIAL_O_RESERVA', 'MEDIA', 'reserva de derechos o proceso judicial', c.status, 'Provisionar la contingencia.');
    if (stage >= 5 && !mine(docs).some((d) => d.kind === 'FINIQUITO' && d.cycle === c.cycle)) add('FIN_DOCUMENTACION_INCOMPLETA', 'MEDIA', 'documentación incompleta', 'Falta el finiquito generado.', 'Generar el documento.');
    const pays = mine(payments), active = pays.filter((p) => !['ANULADO', 'RECHAZADO'].includes(p.status));
    for (const p of active.filter((x) => ['PARCIAL', 'PAGADO'].includes(x.status))) add('FIN_PAGO_NO_CONCILIADO', 'ALTA', 'pago no conciliado', `Pago ${p.number}.`, 'Conciliar contra cartola.');
    if (res) { const worker = active.filter((p) => p.kind === 'TRABAJADOR'), sum = worker.reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0)); if (worker.length && !sum.equals(res.totals.liquido)) add('FIN_DIFERENCIA_APROBADO_PAGADO', 'ALTA', 'diferencia entre aprobado y pagado', `Aprobado ${res.totals.liquido}, instruido ${sum.toFixed(0)}.`, 'Revisar los pagos.'); }
    const paid = active.flatMap((p) => moves.filter((m) => m.paymentId === p.id && m.kind === 'PAGO'));
    if (active.some((p) => p.paidAmount.greaterThan(p.amount))) add('FIN_PAGO_DUPLICADO', 'ALTA', 'duplicidad de pagos', 'Pagado sobre lo instruido.', 'Revisar y recuperar.');
    if (paid.some((m) => !m.documentId)) add('FIN_SIN_COMPROBANTE', 'ALTA', 'pago sin comprobante', 'Movimiento sin evidencia.', 'Incorporar el comprobante.');
    if (mine(events).length && stage >= 2) add('FIN_MODIFICADO_TRAS_APROBACION', 'MEDIA', 'modificación posterior a aprobación', `${mine(events).length} cambio(s); ciclo ${c.cycle}.`, 'Verificar la nueva aprobación.');
  }
  return out;
}
