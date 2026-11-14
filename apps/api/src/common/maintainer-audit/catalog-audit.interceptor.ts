import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, Observable } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service.js';
import { recordMaintainerAudit } from './maintainer-audit.js';
import { canonicalPath } from '../../master-data/canonical-path.js';

/** Catálogos de operación simple (POST / PATCH :id / DELETE :id): recurso HTTP → modelo de Prisma. */
export const AUDITED_CATALOGS: Record<string, string> = {
  'afp-entities': 'afpEntity', 'health-institutions': 'healthInstitution', mutualities: 'mutuality', ccafs: 'ccaf',
  banks: 'bank', 'bank-account-types': 'bankAccountType', 'payment-methods': 'paymentMethod',
  'labor-regimes': 'laborRegime', 'contract-types': 'contractType', 'staff-categories': 'staffCategory',
  'event-types': 'eventType', 'event-reasons': 'eventReason', 'economic-indicators': 'economicIndicator',
  countries: 'country', regions: 'region', communes: 'commune', nationalities: 'nationality',
  'business-units': 'businessUnit', divisions: 'division', 'legal-entities': 'legalEntity',
  'aps-employee-categories': 'apsEmployeeCategory', 'aps-facility-types': 'apsFacilityType', 'aps-health-facilities': 'apsHealthFacility',
  'aps-health-services': 'apsHealthService', 'aps-labor-institutions': 'apsLaborInstitution', 'aps-professions': 'apsProfession',
  'aps-training-activities': 'apsTrainingActivity', 'aps-training-duration-rules': 'apsTrainingDurationRule',
  'aps-training-evaluation-levels': 'apsTrainingEvaluationLevel', 'aps-training-technical-levels': 'apsTrainingTechnicalLevel',
  'aps-training-types': 'apsTrainingType', 'education-institution-types': 'educationInstitutionType',
  'education-institutions': 'educationInstitution', 'education-types': 'educationType',
  // MNT-01: catálogos que no tenían bitácora.
  'address-types': 'addressType', 'phone-types': 'phoneType', 'contract-annex-types': 'contractAnnexType', 'tax-brackets': 'taxBracket',
};

const WRITE = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const ACTION: Record<string, string> = { POST: 'CREACION', PATCH: 'MODIFICACION', PUT: 'MODIFICACION', DELETE: 'ELIMINACION' };
type Row = Record<string, unknown> & { id: string };
type Delegate = { findUnique(a: { where: { id: string } }): Promise<Row | null> };
type Req = { method: string; path?: string; originalUrl?: string; params?: Record<string, string>; user?: { email?: string }; headers: Record<string, string | undefined> };

/** Valores que cambiaron: { campo: { de, a } }, sin las marcas de tiempo técnicas. */
export function changedFields(before: Row, after: Row) {
  const out: Record<string, { de: unknown; a: unknown }> = {};
  for (const k of Object.keys(after)) {
    if (k === 'updatedAt' || k === 'createdAt') continue;
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = { de: before[k] ?? null, a: after[k] ?? null };
  }
  return out;
}

/** Acción auditable de una modificación según el cambio de estado. */
export function classifyAction(method: string, before: Row | null, after: Row | null) {
  if (method !== 'PATCH' && method !== 'PUT') return ACTION[method];
  const was = before?.isActive ?? (before?.status === undefined ? undefined : before.status === 'ACTIVE');
  const is = after?.isActive ?? (after?.status === undefined ? undefined : after.status === 'ACTIVE');
  if (was === true && is === false) return 'DESACTIVACION';
  if (was === false && is === true) return 'REACTIVACION';
  return 'MODIFICACION';
}

/**
 * Bitácora de los catálogos de operación simple sin tocar cada servicio: toma el estado previo, deja
 * correr la operación y, solo si tuvo éxito, registra usuario, valores anteriores y nuevos, y motivo
 * (cabecera X-Change-Reason). Un fallo de la bitácora se informa en el registro y no revierte el cambio.
 */
@Injectable()
export class CatalogAuditInterceptor implements NestInterceptor {
  private readonly log = new Logger(CatalogAuditInterceptor.name);
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Req>();
    // AUT-01: la ruta que Nest efectivamente atiende (no la URL cruda): /api/BANKS o /api//banks también quedan auditadas.
    const segments = canonicalPath(context).split('/').filter(Boolean);
    const model = segments.length <= 2 && WRITE.has(req.method) ? AUDITED_CATALOGS[segments[0]] : undefined;
    if (!model) return next.handle();
    return from(this.audited(req, segments[0], model, segments[1], next));
  }

  private async audited(req: Req, entity: string, model: string, id: string | undefined, next: CallHandler) {
    const delegate = (this.prisma as unknown as Record<string, Delegate | undefined>)[model];
    if (!delegate) { this.log.error(`Modelo sin bitácora: ${model}`); return lastValueFrom(next.handle()); }
    const before = id ? await delegate.findUnique({ where: { id } }) : null;
    const result = (await lastValueFrom(next.handle())) as Row | undefined;
    const after = req.method === 'DELETE' ? null : (result ?? null);
    const entityId = id ?? after?.id;
    if (!entityId) return result;
    try {
      const raw = req.headers['x-change-reason'];
      await recordMaintainerAudit(this.prisma, {
        entity, entityId, action: classifyAction(req.method, before, after), before, after,
        reason: raw ? decodeURIComponent(raw).slice(0, 500) : null, performedBy: req.user?.email ?? 'desconocido',
      });
    } catch (e) {
      this.log.error(`No se pudo registrar la bitácora de ${entity}/${entityId}: ${(e as Error).message}`);
    }
    return result;
  }
}
