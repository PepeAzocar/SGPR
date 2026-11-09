/** Agente Auditor de protección de datos: detecta y comunica; no corrige, no borra, no autoriza. */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PrismaService } from '../prisma/prisma.service.js';
import { retentionExpired, THRESHOLDS } from './privacy-rules.js';

export interface PrivacyFinding { code: string; severity: 'ALTA' | 'MEDIA' | 'BAJA' | 'INFO'; title: string; detail: string; employeeId?: string | null; reference?: string | null; recommendation: string }
const SENSITIVE_PERMS = ['people.bank.reveal', 'people.bank.manage', 'people.family.manage', 'people.union.manage', 'medical_leaves.view', 'judicial.sensitive', 'privacy.manage'];
const day = (d: Date) => d.toISOString().slice(0, 10);

export function backupDirectory() { return resolve(process.env.BACKUP_DIR ?? join(process.cwd(), '..', '..', 'RESPALDOS_BD')); }

export async function privacyFindings(db: PrismaService, legalEntityId: string | null): Promise<PrivacyFinding[]> {
  const out: PrivacyFinding[] = [];
  const add = (code: string, severity: PrivacyFinding['severity'], title: string, detail: string, recommendation: string, reference: string | null = null, employeeId: string | null = null) => out.push({ code, severity, title, detail, recommendation, reference, employeeId });
  const now = new Date(), since = new Date(now.getTime() - 86_400_000), today = day(now);

  // Accesos indebidos o masivos, descargas y exportaciones (último día)
  const recent = await db.dpAccess.findMany({ where: { createdAt: { gte: since } }, select: { userId: true, userEmail: true, kind: true, employeeId: true, category: true } });
  const byUser = new Map<string, typeof recent>();
  for (const a of recent) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), a]);
  for (const [, list] of byUser) {
    const who = list[0].userEmail, people = new Set(list.filter((x) => x.employeeId).map((x) => x.employeeId)).size;
    if (people > THRESHOLDS.massPeoplePerDay) add('DP_ACCESO_MASIVO', 'ALTA', `Acceso masivo a fichas: ${who}`, `${people} personas distintas en 24 h.`, 'Verificar la finalidad del acceso.');
    const dl = list.filter((x) => x.kind === 'DESCARGA').length;
    if (dl > THRESHOLDS.downloadsPerDay) add('DP_DESCARGAS_SENSIBLES', 'ALTA', `Descargas de documentos: ${who}`, `${dl} descargas en 24 h.`, 'Revisar si corresponden a su función.');
    const ex = list.filter((x) => x.kind === 'EXPORTACION').length;
    if (ex > THRESHOLDS.exportsPerDay) add('DP_EXPORTACIONES', 'ALTA', `Exportaciones: ${who}`, `${ex} exportaciones en 24 h.`, 'Confirmar autorización de las exportaciones.');
    const rv = list.filter((x) => x.kind === 'REVELACION').length;
    if (rv > THRESHOLDS.revealsPerDay) add('DP_REVELACIONES_CUENTA', 'ALTA', `Números de cuenta completos: ${who}`, `${rv} cuentas reveladas en 24 h.`, 'Confirmar que corresponden a pagos o verificaciones propias de su función.');
  }

  // Accesos cruzados entre empresas: el usuario consultó personas fuera de su alcance asignado
  const scoped = await db.userLegalEntityScope.findMany({ select: { userId: true, legalEntityId: true } });
  const scopeOf = new Map<string, Set<string>>();
  for (const s of scoped) scopeOf.set(s.userId, new Set([...(scopeOf.get(s.userId) ?? []), s.legalEntityId]));
  const touched = [...new Set(recent.filter((a) => a.employeeId && scopeOf.has(a.userId)).map((a) => a.employeeId!))];
  if (touched.length) {
    const contracts = await db.contract.findMany({ where: { employeeId: { in: touched } }, select: { employeeId: true, legalEntityId: true } });
    for (const a of recent.filter((x) => x.employeeId && scopeOf.has(x.userId))) {
      const entities = contracts.filter((c) => c.employeeId === a.employeeId).map((c) => c.legalEntityId);
      if (entities.length && !entities.some((e) => scopeOf.get(a.userId)!.has(e))) { add('DP_ACCESO_CRUZADO', 'ALTA', `Acceso fuera de su empresa: ${a.userEmail}`, `Categoría ${a.category}.`, 'Revisar el alcance por empresa del usuario.', null, a.employeeId); break; }
    }
  }

  // Usuarios con permisos excesivos o sin roles granulares
  const users = await db.user.findMany({ where: { isActive: true }, select: { id: true, email: true, role: true, accessRoles: { select: { role: { select: { permissions: { select: { permission: { select: { code: true } } } } } } } } } });
  for (const u of users) {
    const perms = new Set(u.accessRoles.flatMap((r) => r.role.permissions.map((p) => p.permission.code)));
    if (u.role === 'RRHH') add('DP_ROL_LEGADO', 'MEDIA', `Usuario con rol legado RRHH: ${u.email}`, 'El rol legado concede acceso amplio fuera de los datos sensibles.', 'Asignar roles granulares y retirar el rol legado.');
    const sens = SENSITIVE_PERMS.filter((p) => perms.has(p));
    if (sens.length >= 5) add('DP_PERMISOS_EXCESIVOS', 'MEDIA', `Acumulación de permisos sensibles: ${u.email}`, sens.join(', '), 'Aplicar mínimo privilegio.');
  }

  // Datos sin finalidad documentada y tratamientos sin validar
  const [classes, mapped, treatments] = await Promise.all([db.payrollDataClass.findMany({ select: { code: true } }), db.dpDataClass.findMany(), db.dpTreatment.findMany({ where: legalEntityId ? { OR: [{ legalEntityId }, { legalEntityId: null }] } : {} })]);
  for (const c of classes) if (!mapped.some((m) => m.classCode === c.code)) add('DP_SIN_FINALIDAD', 'ALTA', `Clase de Datos ${c.code} sin tratamiento`, 'No tiene finalidad, base legal ni conservación documentadas.', 'Asociarla a un tratamiento del inventario.');
  const pendingT = treatments.filter((t) => t.status !== 'VIGENTE');
  if (pendingT.length) add('DP_TRATAMIENTOS_POR_VALIDAR', 'MEDIA', `${pendingT.length} tratamientos sin validación jurídica`, pendingT.map((t) => t.code).slice(0, 20).join(', '), 'Validar base legal, finalidad y conservación.');

  // Conservación vencida (solo con plazo determinado)
  const timed = treatments.filter((t) => t.retentionYears);
  if (timed.length) {
    const ended = await db.contract.groupBy({ by: ['employeeId'], _max: { endDate: true }, _count: { _all: true } });
    const open = new Set((await db.contract.findMany({ where: { endDate: null }, select: { employeeId: true } })).map((c) => c.employeeId));
    for (const t of timed) {
      const n = ended.filter((e) => !open.has(e.employeeId) && retentionExpired(e._max.endDate ? day(e._max.endDate) : null, t.retentionYears, today)).length;
      if (n) add('DP_CONSERVACION_VENCIDA', 'MEDIA', `${t.code}: ${n} persona(s) con plazo de conservación vencido`, `Plazo ${t.retentionYears} años desde el término de la relación.`, 'Evaluar supresión o anonimización; no eliminar sin revisar obligaciones legales.', t.code);
    }
  }

  // Respaldos sin cifrar
  const dir = backupDirectory();
  if (existsSync(dir)) {
    const plain = readdirSync(dir).filter((f) => /\.(backup|dump|sql)$/i.test(f));
    if (plain.length) add('DP_RESPALDOS_SIN_CIFRAR', 'ALTA', `${plain.length} respaldo(s) de base sin cifrar`, `Carpeta de respaldos local.`, 'Generar respaldos cifrados y custodiar la clave fuera del equipo.');
  }

  // Solicitudes de titulares por vencer o vencidas; incidentes sin resolver
  const soon = new Date(now.getTime() + THRESHOLDS.dueSoonDays * 86_400_000);
  for (const r of await db.dpRequest.findMany({ where: { status: { notIn: ['CERRADA', 'ACOGIDA', 'ACOGIDA_PARCIAL', 'RECHAZADA'] }, dueAt: { lte: soon }, ...(legalEntityId ? { legalEntityId } : {}) } })) {
    add(r.dueAt < now ? 'DP_SOLICITUD_VENCIDA' : 'DP_SOLICITUD_POR_VENCER', r.dueAt < now ? 'ALTA' : 'MEDIA', `Solicitud ${r.number} (${r.kind})`, `Vence el ${day(r.dueAt)}.`, 'Responder dentro del plazo legal.', `DSR-${r.number}`, r.employeeId);
  }
  const old = new Date(now.getTime() - THRESHOLDS.incidentOpenDays * 86_400_000);
  for (const i of await db.dpIncident.findMany({ where: { status: { not: 'CERRADO' }, ...(legalEntityId ? { legalEntityId } : {}) } })) {
    if (i.riskReasonable && !i.reportedAgencyAt) add('DP_INCIDENTE_SIN_REPORTE', 'ALTA', `Incidente ${i.number} sin reporte a la Agencia`, 'Con riesgo razonable para los titulares.', 'Reportar sin dilaciones indebidas (art. 14 sexies).', `INC-${i.number}`);
    else if (i.detectedAt < old) add('DP_INCIDENTE_ABIERTO', 'MEDIA', `Incidente ${i.number} sin cerrar`, `Detectado el ${day(i.detectedAt)}.`, 'Completar medidas y cierre.', `INC-${i.number}`);
  }
  for (const m of await db.dpMeasure.findMany({ where: { status: { not: 'CUMPLIDA' }, dueOn: { lt: now } } })) add('DP_MEDIDA_VENCIDA', 'MEDIA', `Medida correctiva vencida: ${m.title}`, `Venció el ${day(m.dueOn!)}.`, 'Ejecutar o reprogramar con fundamento.', m.source);
  const reviews = await db.dpAutomatedDecision.count({ where: { reviewRequestedAt: { not: null }, reviewedAt: null } });
  if (reviews) add('DP_REVISION_HUMANA_PENDIENTE', 'MEDIA', `${reviews} solicitud(es) de revisión humana de decisiones automatizadas`, 'Art. 8° bis.', 'Revisar y responder.');
  return out;
}
