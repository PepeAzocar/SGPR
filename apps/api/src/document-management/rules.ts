/**
 * GPR-GD — reglas puras (sin base de datos) del repositorio documental. Se prueban en
 * document-management.spec.ts y las usan los servicios y GPR-FE.
 */

export const DOCUMENT_STATUS = ['BORRADOR', 'VIGENTE', 'ANULADO'] as const;
export const SIGNATURE_POLICIES = ['NO_REQUIERE', 'OPCIONAL', 'OBLIGATORIA'] as const;
export const DELIVERY_CHANNELS = ['ELECTRONICO', 'PRESENCIAL', 'CORREO_POSTAL', 'OTRO'] as const;
export const ALTERNATIVE_CHANNELS = ['PRESENCIAL', 'CORREO_POSTAL', 'OTRO'] as const;

/** Clases funcionales del alcance inicial; el repositorio admite cualquier otra (no es un enum cerrado). */
export const SOURCE_KINDS = {
  CONTRATO: 'CONTRATO',
  ANEXO: 'ANEXO',
  LIQUIDACION_REGULAR: 'LIQUIDACION_REGULAR',
  LIQUIDACION_CORRECCION: 'LIQUIDACION_CORRECCION',
} as const;

export interface CategoryScope {
  id: string;
  code: string;
  documentKind: string;
  legalEntityId: string | null;
  laborRegimeId: string | null;
  active: boolean;
}

/**
 * Categoría aplicable a una clase documental para una empresa y un régimen: la más específica
 * (empresa + régimen > empresa > régimen > general). Sin categoría activa → null (no se supone).
 */
export function resolveCategory<T extends CategoryScope>(categories: T[], documentKind: string, legalEntityId: string, laborRegimeId: string | null): T | null {
  const score = (c: T) => {
    if (!c.active || c.documentKind !== documentKind) return -1;
    if (c.legalEntityId && c.legalEntityId !== legalEntityId) return -1;
    if (c.laborRegimeId && c.laborRegimeId !== laborRegimeId) return -1;
    return (c.legalEntityId ? 2 : 0) + (c.laborRegimeId ? 1 : 0);
  };
  const ranked = categories.map((c) => ({ c, s: score(c) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || a.c.code.localeCompare(b.c.code));
  return ranked[0]?.c ?? null;
}

/** Estado efectivo: VENCIDO se deriva de la fecha de término de vigencia (no se guarda). */
export function effectiveStatus(doc: { status: string; validTo: Date | null }, today: string): string {
  if (doc.status === 'VIGENTE' && doc.validTo && doc.validTo.toISOString().slice(0, 10) < today) return 'VENCIDO';
  return doc.status;
}

export function documentNumber(prefix: string, year: number, seq: number) {
  return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
}

/** Período AAAA-MM de una liquidación. */
export function periodKey(year: number, month: number) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Título legible de una liquidación (regular o corrección N). */
export function payrollTitle(kind: 'REGULAR' | 'CORRECTION', key: string, correctionNumber: number | null) {
  return kind === 'REGULAR' ? `Liquidación de remuneraciones ${key}` : `Liquidación de corrección N.º ${correctionNumber ?? '?'} ${key}`;
}

/**
 * Entrega: el canal electrónico exige consentimiento OTORGADO vigente; sin él se usa el canal
 * alternativo informado por el colaborador (o uno no electrónico).
 */
export function deliveryChannelAllowed(channel: string, consent: { status: string } | null): { ok: true } | { ok: false; reason: string } {
  if (!(DELIVERY_CHANNELS as readonly string[]).includes(channel)) return { ok: false, reason: `Canal no permitido: ${channel}` };
  if (channel === 'ELECTRONICO' && consent?.status !== 'OTORGADO') {
    return { ok: false, reason: 'La entrega electrónica exige consentimiento vigente del colaborador para documentación laboral electrónica; use el canal alternativo' };
  }
  return { ok: true };
}

/** Transiciones de entrega: EMITIDO → ENTREGADO → RECIBIDO; ANULADO solo antes de la recepción. */
export function nextDeliveryStatus(current: string, action: 'ENTREGAR' | 'RECIBIR' | 'ANULAR'): string {
  if (action === 'ENTREGAR' && current === 'EMITIDO') return 'ENTREGADO';
  if (action === 'RECIBIR' && (current === 'ENTREGADO' || current === 'EMITIDO')) return 'RECIBIDO';
  if (action === 'ANULAR' && (current === 'EMITIDO' || current === 'ENTREGADO')) return 'ANULADO';
  throw new Error(`Transición de entrega no permitida: ${current} → ${action}`);
}

/** Nombre de archivo seguro para descargas. */
export function safeFileName(name: string) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').slice(0, 120) || 'documento.pdf';
}
