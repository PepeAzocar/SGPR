import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { readStoredFile, sha256Of } from '../../medical-leaves/private-storage.js';
import { addDays, dayOf, diffDays } from '../engine/days.js';
import { canonical, PortalAuditService } from './portal-audit.service.js';
import { sha256Hex } from '../security/portal-crypto.js';
import { todayDay, VacationService } from './vacation.service.js';
import type { Actor } from './absence-requests.service.js';
import { judicialFindings } from '../../judicial-retentions/rj-findings.js';
import { separationFindings } from '../../separations/fin-findings.js';
import { privacyFindings } from '../../privacy/privacy-findings.js';
import { lreFindings } from '../../payroll-books/lre-findings.js';

export interface Finding { code: string; severity: 'ALTA' | 'MEDIA' | 'BAJA' | 'INFO'; title: string; detail: string; employeeId?: string | null; reference?: string | null; recommendation: string }

/**
 * Agente Auditor: identifica, documenta y reporta inconsistencias. Es de SOLO LECTURA: no modifica
 * saldos, no aprueba ni rechaza solicitudes y no corrige datos; las regularizaciones siguen los
 * circuitos de aprobación independientes (propuestas con doble control).
 */
@Injectable()
export class PortalAuditorService {
  constructor(private readonly prisma: PrismaService, private readonly vac: VacationService, private readonly audit: PortalAuditService) {}

  private fileOk(storageKey: string, sha: string) {
    try { return sha256Of(readStoredFile(storageKey)) === sha; } catch { return false; }
  }

  async run(actor: Actor, legalEntityId?: string | null) {
    const f: Finding[] = [];
    const today = todayDay();
    const leFilter = legalEntityId ? { legalEntityId } : {};

    // Retenciones judiciales: mismos hallazgos que su Agente Auditor (solo lectura).
    f.push(...await judicialFindings(this.prisma, legalEntityId ?? null));
    f.push(...await separationFindings(this.prisma, legalEntityId ?? null));
    f.push(...await privacyFindings(this.prisma, legalEntityId ?? null));
    f.push(...await lreFindings(this.prisma, legalEntityId ?? null));

    // 1. Normas y calendario
    const norms = await this.prisma.legalNorm.findMany({ where: { status: 'POR_VALIDAR' } });
    for (const n of norms) f.push({ code: 'NORMA_POR_VALIDAR', severity: 'MEDIA', title: `Norma ${n.code} v${n.version} pendiente de validación`, detail: `${n.name} (${n.article}). ${n.notes ?? ''}`, reference: n.code, recommendation: 'Validar el valor con su fuente oficial y registrar una versión VIGENTE.' });
    const years = await this.prisma.calendarYear.findMany({ where: { status: { not: 'VALIDADO' } } });
    for (const y of years) f.push({ code: 'CALENDARIO_NO_VALIDADO', severity: 'MEDIA', title: `Calendario de feriados ${y.year} sin validar`, detail: 'Los días hábiles de las solicitudes de ese año se calculan con feriados calculados por regla legal.', reference: String(y.year), recommendation: 'RR.HH. debe revisar feriados extraordinarios y validar el año.' });

    // 2. Saldos por colaborador (acumulación art. 70, sobregiros)
    const contracts = await this.prisma.contract.findMany({ where: { ...leFilter, laborRegime: { code: 'CODIGO_TRABAJO' } }, select: { employeeId: true, legalEntityId: true }, distinct: ['employeeId', 'legalEntityId'] });
    for (const c of contracts) {
      try {
        const ctx = await this.vac.context(c.employeeId, c.legalEntityId);
        if (!ctx.regimeSupported || ctx.terminated) continue;
        const { balance } = await this.vac.vacationBalance(ctx);
        if (balance.accumulatedPeriods >= 2) f.push({ code: 'FERIADO_ACUMULADO', severity: 'ALTA', title: `${ctx.employee.fullName}: ${balance.accumulatedPeriods} períodos de feriado acumulados`, detail: `Saldo disponible ${balance.available} días. El art. 70 permite acumular hasta dos períodos; el empleador debe otorgar al menos el primero antes de completar el tercer año.`, employeeId: c.employeeId, recommendation: 'Programar el feriado más antiguo con el trabajador. GPR no elimina días acumulados.' });
        if (balance.available < -balance.accrued - 0.001) f.push({ code: 'SOBREGIRO_FERIADO', severity: 'ALTA', title: `${ctx.employee.fullName}: días usados superan lo adquirido y devengado`, detail: `Disponible ${balance.available}, devengado ${balance.accrued}.`, employeeId: c.employeeId, recommendation: 'Revisar solicitudes aprobadas y registrar un ajuste con doble control si corresponde.' });
        const comp = await this.vac.compensatoryBalance(ctx);
        if (comp.expiredDays > 0) f.push({ code: 'DESCANSO_VENCIDO', severity: 'ALTA', title: `${ctx.employee.fullName}: descanso compensatorio no utilizado oportunamente`, detail: `${comp.expiredDays} jornadas vencidas sin uso.`, employeeId: c.employeeId, recommendation: 'Las horas no compensadas oportunamente deben pagarse como extraordinarias.' });
        if (comp.overdraft) f.push({ code: 'DESCANSO_SOBREGIRO', severity: 'ALTA', title: `${ctx.employee.fullName}: uso de descanso compensatorio superior a lo acreditado`, detail: 'Las solicitudes aprobadas superan los créditos.', employeeId: c.employeeId, recommendation: 'Revisar los créditos y solicitudes.' });
      } catch (e) {
        f.push({ code: 'SALDO_NO_CALCULABLE', severity: 'MEDIA', title: 'No fue posible calcular un saldo', detail: (e as Error).message, employeeId: c.employeeId, recommendation: 'Revisar los antecedentes contractuales y las normas vigentes.' });
      }
    }

    // 3. Solicitudes: evidencia documental, superposiciones con licencias, plazos, empresa
    const reqs = await this.prisma.absenceRequest.findMany({ where: { ...leFilter } });
    for (const r of reqs) {
      if (!r.documentId) f.push({ code: 'SOLICITUD_SIN_EVIDENCIA', severity: 'ALTA', title: `${r.number} sin comprobante en Gestión Documental`, detail: 'La solicitud no tiene documento de respaldo.', employeeId: r.employeeId, reference: r.number, recommendation: 'Revisar la integración documental.' });
      if (['APROBADA', 'RECHAZADA', 'ANULADA'].includes(r.status) && !r.resolutionDocumentId) f.push({ code: 'RESOLUCION_SIN_EVIDENCIA', severity: 'ALTA', title: `${r.number} resuelta sin documento de resolución`, detail: r.status, employeeId: r.employeeId, reference: r.number, recommendation: 'Revisar la integración documental.' });
      if (r.status === 'APROBADA') {
        const ml = await this.vac.medicalOverlaps(r.employeeId, dayOf(r.startDate), dayOf(r.endDate));
        if (ml.length) f.push({ code: 'SUPERPOSICION_LICENCIA', severity: 'MEDIA', title: `${r.number} se superpone con licencia médica: feriado suspendido`, detail: ml.map((m) => `${m.ref} ${m.from}..${m.to}`).join('; '), employeeId: r.employeeId, reference: r.number, recommendation: 'Los días hábiles superpuestos vuelven al saldo (Dictamen DT 6256/279). Acordar con el trabajador cuándo hará uso de ellos.' });
      }
      if (r.status === 'ENVIADA' && diffDays(dayOf(r.createdAt), today) > 10) f.push({ code: 'SOLICITUD_SIN_RESOLVER', severity: 'MEDIA', title: `${r.number} lleva ${diffDays(dayOf(r.createdAt), today)} días sin resolución`, detail: `Etapa ${r.currentStep}.`, employeeId: r.employeeId, reference: r.number, recommendation: 'Resolver o informar al trabajador.' });
      if (r.status === 'ENVIADA' && dayOf(r.startDate) < today) f.push({ code: 'SOLICITUD_VENCIDA_SIN_RESOLVER', severity: 'ALTA', title: `${r.number} comenzó sin estar resuelta`, detail: `Inicio ${dayOf(r.startDate)}.`, employeeId: r.employeeId, reference: r.number, recommendation: 'Resolver la solicitud y regularizar la asistencia.' });
      const has = await this.prisma.contract.count({ where: { employeeId: r.employeeId, legalEntityId: r.legalEntityId } });
      if (!has) f.push({ code: 'EMPRESA_INCONSISTENTE', severity: 'ALTA', title: `${r.number} asociada a una empresa sin contrato del trabajador`, detail: r.legalEntityId, employeeId: r.employeeId, reference: r.number, recommendation: 'Revisar posible acceso cruzado entre empresas.' });
    }
    for (const docId of reqs.flatMap((r) => [r.documentId, r.resolutionDocumentId]).filter((x): x is string => !!x)) {
      const v = await this.prisma.employeeDocumentVersion.findFirst({ where: { documentId: docId }, orderBy: { versionNumber: 'desc' } });
      if (v && !this.fileOk(v.storageKey, v.sha256)) f.push({ code: 'INTEGRIDAD_DOCUMENTO', severity: 'ALTA', title: 'Documento de ausencia alterado o inaccesible', detail: `Documento ${docId} v${v.versionNumber}: el archivo no coincide con su SHA-256.`, reference: docId, recommendation: 'Investigar el almacenamiento privado; no reemplazar el archivo.' });
    }

    // 4. Horas extraordinarias: doble compensación y tope anual
    const dbl = await this.prisma.$queryRaw<Array<{ id: string; employeeId: string }>>`SELECT c.id, c."employeeId" FROM "dc_credito" c JOIN "WorkRequest" w ON w.id = c."workRequestId" WHERE w."payrollInputId" IS NOT NULL`;
    for (const d of dbl) f.push({ code: 'DOBLE_COMPENSACION', severity: 'ALTA', title: 'Hora extraordinaria compensada con descanso y traspasada a Nómina', detail: `Crédito ${d.id}.`, employeeId: d.employeeId, reference: d.id, recommendation: 'Revertir uno de los dos tratamientos por los circuitos de aprobación.' });
    const cap = await this.prisma.$queryRaw<Array<{ employeeId: string; annualityStart: Date; days: number }>>`SELECT "employeeId", "annualityStart", SUM("restMinutes"::numeric / "dailyMinutes")::float AS days FROM "dc_credito" GROUP BY 1, 2 HAVING SUM("restMinutes"::numeric / "dailyMinutes") > 5.0001`;
    for (const c of cap) f.push({ code: 'DESCANSO_SOBRE_TOPE', severity: 'ALTA', title: 'Créditos de descanso sobre el tope anual', detail: `Anualidad ${dayOf(c.annualityStart)}: ${c.days.toFixed(2)} días.`, employeeId: c.employeeId, recommendation: 'Revisar los créditos; el exceso debe pagarse.' });

    // 5. Certificados: integridad
    const certs = await this.prisma.issuedCertificate.findMany({ where: { ...leFilter } });
    for (const c of certs) {
      const v = await this.prisma.employeeDocumentVersion.findUnique({ where: { id: c.versionId } });
      if (!v || v.sha256 !== c.sha256 || !this.fileOk(v.storageKey, c.sha256)) f.push({ code: 'INTEGRIDAD_CERTIFICADO', severity: 'ALTA', title: `Certificado ${c.number} no coincide con su huella`, detail: 'El archivo almacenado no corresponde al SHA-256 registrado.', employeeId: c.employeeId, reference: c.number, recommendation: 'Anular y reemitir; investigar el almacenamiento.' });
    }

    // 6. Seguridad del portal
    const since = new Date(Date.now() - 24 * 3_600_000);
    const byIp = await this.prisma.$queryRaw<Array<{ ip: string | null; n: number }>>`SELECT ip, COUNT(*)::int AS n FROM "portal_intento" WHERE "createdAt" >= ${since} AND result LIKE 'CONTRASENA_INCORRECTA%' GROUP BY ip HAVING COUNT(*) >= 20`;
    for (const r of byIp) f.push({ code: 'FUERZA_BRUTA', severity: 'ALTA', title: 'Intentos fallidos masivos desde una misma dirección', detail: `${r.n} intentos fallidos en 24 horas desde ${r.ip ?? 'desconocida'}.`, recommendation: 'Revisar el bloqueo en el proxy inverso.' });
    const reuse = await this.prisma.portalAttempt.count({ where: { createdAt: { gte: since }, result: 'TOKEN_REUTILIZADO' } });
    if (reuse) f.push({ code: 'REUTILIZACION_ENLACE', severity: 'MEDIA', title: 'Intentos de reutilizar enlaces de recuperación', detail: `${reuse} intentos en 24 horas.`, recommendation: 'Verificar con los titulares; puede indicar un intento de recuperación fraudulenta.' });
    const stale = await this.prisma.portalSession.count({ where: { revokedAt: null, expiresAt: { lt: new Date() } } });
    if (stale) f.push({ code: 'SESIONES_EXPIRADAS_ABIERTAS', severity: 'INFO', title: 'Sesiones expiradas no marcadas', detail: `${stale} sesiones vencidas (no son utilizables: el servidor valida la expiración en cada acceso).`, recommendation: 'Sin acción; se marcan al intentar usarse.' });
    const chain = await this.audit.verifyChain();
    if (!chain.ok) f.push({ code: 'CADENA_AUDITORIA_ROTA', severity: 'ALTA', title: 'La cadena de trazabilidad fue alterada', detail: `Primer evento inconsistente: ${chain.brokenAt}.`, reference: chain.brokenAt, recommendation: 'Investigar de inmediato: los eventos son append-only.' });
    else f.push({ code: 'CADENA_AUDITORIA_OK', severity: 'INFO', title: 'Cadena de trazabilidad íntegra', detail: `${chain.events} eventos verificados.`, recommendation: 'Sin acción.' });

    const id = randomUUID();
    const sha = sha256Hex(canonical(f));
    await this.prisma.portalAuditorRun.create({ data: { id, ranBy: actor.email, legalEntityId: legalEntityId ?? null, findingsCount: f.filter((x) => x.severity !== 'INFO').length, findings: f as unknown as Prisma.InputJsonValue, sha256: sha } });
    await this.audit.record({ channel: 'ADMIN', actorUserId: actor.userId, actorEmail: actor.email, legalEntityId: legalEntityId ?? null, eventType: 'AGENTE_AUDITOR_EJECUTADO', entity: 'col_auditor_ejecucion', entityId: id, detail: { hallazgos: f.length, sha256: sha } });
    return { id, ranAt: new Date(), findings: f, sha256: sha, summary: { ALTA: f.filter((x) => x.severity === 'ALTA').length, MEDIA: f.filter((x) => x.severity === 'MEDIA').length, BAJA: f.filter((x) => x.severity === 'BAJA').length, INFO: f.filter((x) => x.severity === 'INFO').length } };
  }

  runs() { return this.prisma.portalAuditorRun.findMany({ orderBy: { ranAt: 'desc' }, take: 50, select: { id: true, ranAt: true, ranBy: true, findingsCount: true, sha256: true, legalEntityId: true } }); }
  run1(id: string) { return this.prisma.portalAuditorRun.findUnique({ where: { id } }); }
}

export { addDays };
