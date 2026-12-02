import { createHash } from 'node:crypto';
import { buildPdf } from '../../common/pdf/simple-pdf.js';
import { assertHmac } from './webhook-signature.js';
import { InvalidWebhookError, type ProviderContext, type ProviderRequestInput, type ProviderWebhookEvent, type SignatureProvider, type SignatureSnapshot } from './signature-provider.js';

export const SIMULATION_NOTICE = 'SIMULACION - SIN VALIDEZ JURIDICA';
/** DOC-01: leyenda obligatoria de todo documento u operación firmada con el proveedor MOCK. */
export const MOCK_SIGNATURE_LEGEND = 'Firma simulada para efectos de prueba, sin validez jurídica como firma electrónica';

/**
 * Proveedor MOCK — completamente local, sin red ni credenciales. Sirve para probar circuitos,
 * estados, entregas y evidencias. NO produce firmas con validez jurídica: el comprobante lleva una
 * marca de agua en todas sus páginas y solo puede asociarse a documentos de simulación (la base lo
 * impide con fe_solicitud_simulacion_chk y gd_version_control).
 */
export class MockSignatureProvider implements SignatureProvider {
  readonly code = 'MOCK';
  readonly name = 'Proveedor de simulación (local, sin validez jurídica)';
  readonly implemented = true;
  readonly simulation = true;
  readonly supportedModes: Array<'FES' | 'FEA'> = ['FES', 'FEA'];
  readonly requiredCredentials: string[] = [];

  async requestSignature(ctx: ProviderContext, input: ProviderRequestInput) {
    this.assertSimulation(ctx);
    if (!input.document.content.length) throw new Error('Documento vacío');
    const actual = createHash('sha256').update(input.document.content).digest('hex');
    if (actual !== input.document.sha256) throw new Error('El documento enviado no coincide con su SHA-256');
    return { externalId: `MOCK-${input.requestNumber}` };
  }

  async getStatus(_ctx: ProviderContext, externalId: string) {
    return { status: 'GESTIONADO_POR_GPR', detail: { externalId, nota: 'En simulación el estado lo lleva GPR' } };
  }

  async cancel(ctx: ProviderContext) { this.assertSimulation(ctx); }

  async verify(ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot) {
    this.assertSimulation(ctx);
    return { valid: false, detail: { externalId, motivo: 'Firma simulada: no tiene validez jurídica', versionSha256: snapshot.versionSha256 } };
  }

  async retrieveSignedDocument(ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot) {
    this.assertSimulation(ctx);
    const content = buildPdf({
      title: `COMPROBANTE DE FIRMA SIMULADA ${snapshot.requestNumber}`,
      watermark: SIMULATION_NOTICE,
      footer: `${SIMULATION_NOTICE} · ${externalId}`,
      lines: [
        { text: MOCK_SIGNATURE_LEGEND, bold: true },
        { text: 'Este comprobante proviene del proveedor MOCK de GPR. No acredita firma electrónica alguna.', bold: true },
        { text: `Documento: ${snapshot.documentNumber} — ${snapshot.documentTitle}`, gap: 8 },
        `Versión firmada: ${snapshot.versionNumber}`,
        `SHA-256 de la versión: ${snapshot.versionSha256}`,
        { text: 'Firmantes simulados:', bold: true, gap: 8 },
        ...snapshot.signers.map((s) => `${s.role}: ${s.fullName}${s.rut ? ` (${s.rut})` : ''} — ${s.status}${s.actedAt ? ` el ${s.actedAt}` : ''}`),
      ],
    });
    return { content, mimeType: 'application/pdf', fileName: `SIMULACION_${snapshot.requestNumber}.pdf` };
  }

  async getEvidence(_ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot) {
    return { proveedor: this.code, externalId, simulacion: true, aviso: SIMULATION_NOTICE, versionSha256: snapshot.versionSha256 };
  }

  /** Eventos simulados firmados con HMAC-SHA256 (cabecera x-gpr-signature), como haría un proveedor real. */
  parseWebhook(ctx: { secret: string | null }, input: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): ProviderWebhookEvent {
    assertHmac(ctx.secret, input.rawBody, input.headers['x-gpr-signature']);
    let body: Record<string, unknown>;
    try { body = JSON.parse(input.rawBody.toString('utf8')); } catch { throw new InvalidWebhookError('Cuerpo del evento inválido'); }
    const type = String(body.type ?? '');
    if (!['FIRMADO', 'RECHAZADO', 'VENCIDO', 'ANULADO'].includes(type) || !body.eventId || !body.externalId) throw new InvalidWebhookError('Evento incompleto');
    return {
      externalEventId: String(body.eventId), externalId: String(body.externalId), type: type as ProviderWebhookEvent['type'],
      participantId: body.participantId ? String(body.participantId) : null, occurredAt: String(body.occurredAt ?? new Date().toISOString()),
      detail: { ...(body.reason ? { reason: String(body.reason) } : {}) },
    };
  }

  private assertSimulation(ctx: ProviderContext) {
    if (ctx.environment !== 'SIMULACION') throw new Error('El proveedor MOCK solo opera en el ambiente de SIMULACIÓN');
  }
}
