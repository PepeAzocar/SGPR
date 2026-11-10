import type { PrismaService } from '../prisma/prisma.service.js';

export interface LreFinding { code: string; severity: 'ALTA' | 'MEDIA' | 'BAJA' | 'INFO'; title: string; detail: string; recommendation: string; reference: string | null; employeeId: string | null }

/** Plazo del Manual LRE (6.1): hasta el día 15 del mes siguiente al pago (la ficha de la DT indica 15 días hábiles). */
const deadline = (year: number, month: number) => new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 15, 23, 59));

/** Agente Auditor · LRE-01 (solo lectura). Sin datos personales: empresa, período y estado. */
export async function lreFindings(db: PrismaService, legalEntityId: string | null): Promise<LreFinding[]> {
  const out: LreFinding[] = [];
  const add = (code: string, severity: LreFinding['severity'], title: string, detail: string, recommendation: string, reference: string | null = null) => out.push({ code, severity, title, detail, recommendation, reference, employeeId: null });
  const le = legalEntityId ? { legalEntityId } : {};
  const approved = await db.lreMapping.count({ where: { status: 'VIGENTE' } });
  if (!approved) add('LRE_MAPEO_NO_APROBADO', 'ALTA', 'Mapeo de conceptos al LRE sin aprobar', 'Ningún mapeo GPR → LRE está vigente: la exportación oficial está bloqueada.', 'Revisar la propuesta y aprobarla por una persona distinta de su autor.');
  const closed = await db.payrollProcess.findMany({ where: { ...le, type: 'REGULAR', status: 'CLOSED' }, select: { legalEntityId: true, payrollPeriod: { select: { year: true, month: true } } } });
  const now = new Date();
  const entities = [...new Set(closed.map((c) => c.legalEntityId))];
  for (const id of entities) if (!(await db.lreEmployerConfig.count({ where: { legalEntityId: id } }))) add('LRE_SIN_FICHA_EMPLEADOR', 'ALTA', 'Empleador sin ficha LRE', 'Faltan región, comuna, CCAF, organismo Ley 16.744 y la decisión por régimen.', 'Completar la ficha en Nómina → Libros → Configuración.', id);
  const exports = await db.lreEmission.findMany({ where: { ...le, kind: 'EXPORTACION_LRE', status: 'GENERADO' }, select: { id: true, number: true, legalEntityId: true, year: true, month: true, createdAt: true, submissions: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } } } });
  for (const c of closed) {
    const { year, month } = c.payrollPeriod;
    const done = exports.filter((e) => e.legalEntityId === c.legalEntityId && e.year === year && e.month === month);
    if (!done.length && now > deadline(year, month)) add('LRE_PERIODO_SIN_EXPORTAR', 'ALTA', `LRE ${year}-${String(month).padStart(2, '0')} sin exportar`, 'La nómina está cerrada y el plazo del día 15 del mes siguiente venció sin exportación generada en GPR.', 'Exportar y declarar en Mi DT; registrar la evidencia.', c.legalEntityId);
  }
  for (const e of exports) {
    const s = e.submissions[0]?.status;
    if (!s && now.getTime() - e.createdAt.getTime() > 2 * 86_400_000) add('LRE_SIN_PRESENTACION', 'MEDIA', `Exportación LRE N°${e.number} sin presentación registrada`, 'No hay evidencia de su carga en Mi DT.', 'Registrar el comprobante o el resultado de la carga.', e.id);
    if (s && /RECHAZADO|ERROR|OBSERVACIONES/.test(s)) add('LRE_PRESENTACION_CON_PROBLEMAS', 'ALTA', `LRE N°${e.number}: ${s}`, 'Mi DT informó observaciones, rechazo o error.', 'Corregir y rectificar con una nueva exportación.', e.id);
  }
  // Correcciones cerradas después de la última exportación del período: corresponde rectificar.
  const corrections = await db.payrollProcess.findMany({ where: { ...le, type: 'CORRECTION', status: 'CLOSED' }, select: { legalEntityId: true, closedAt: true, correctionNumber: true, payrollPeriod: { select: { year: true, month: true } } } });
  for (const c of corrections) {
    const last = exports.filter((e) => e.legalEntityId === c.legalEntityId && e.year === c.payrollPeriod.year && e.month === c.payrollPeriod.month).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (last && c.closedAt && c.closedAt > last.createdAt) add('LRE_RECTIFICACION_PENDIENTE', 'ALTA', `Corrección N°${c.correctionNumber} posterior al LRE N°${last.number}`, `La corrección del período ${c.payrollPeriod.year}-${String(c.payrollPeriod.month).padStart(2, '0')} se cerró después de exportar.`, 'Generar una nueva exportación (rectificación) y declararla en Mi DT.', last.id);
  }
  return out;
}
