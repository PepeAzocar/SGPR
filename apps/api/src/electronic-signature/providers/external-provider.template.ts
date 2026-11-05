import { assertHmac } from './webhook-signature.js';
import { ProviderUnavailableError, type ProviderContext, type ProviderWebhookEvent, type SignatureProvider } from './signature-provider.js';

/**
 * Plantilla de proveedor REAL — DESACTIVADA. Define la forma de una integración futura (operaciones,
 * credenciales requeridas y validación de eventos) sin conectarse a nada. Mientras no exista un
 * proveedor contratado y validado, toda operación se rechaza y su configuración no puede habilitarse
 * (fe_proveedor_habilitacion_chk exige estado VALIDADO y el servicio exige `implemented`).
 *
 * Para conectar un proveedor real: copiar esta clase, implementar cada operación con su API,
 * declarar sus credenciales, registrar la clase en provider-registry.ts y validar la integración
 * (incluida la verificación normativa: Ley 19.799 y Dirección del Trabajo) antes de habilitarla.
 */
export class ExternalProviderTemplate implements SignatureProvider {
  readonly implemented = false;
  readonly simulation = false;
  readonly supportedModes: Array<'FES' | 'FEA'> = ['FES', 'FEA'];
  readonly requiredCredentials = ['API_KEY', 'API_SECRET'];

  constructor(readonly code: string, readonly name: string) {}

  private unavailable(): never {
    throw new ProviderUnavailableError(`Integración con ${this.name} no habilitada: requiere contratación y validación del proveedor`);
  }
  async requestSignature(_ctx: ProviderContext): Promise<{ externalId: string }> { return this.unavailable(); }
  async getStatus(): Promise<{ status: string }> { return this.unavailable(); }
  async cancel(): Promise<void> { return this.unavailable(); }
  async verify(): Promise<{ valid: boolean; detail: unknown }> { return this.unavailable(); }
  async retrieveSignedDocument(): Promise<{ content: Buffer; mimeType: string; fileName: string }> { return this.unavailable(); }
  async getEvidence(): Promise<Record<string, unknown>> { return this.unavailable(); }
  parseWebhook(ctx: { secret: string | null }, input: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): ProviderWebhookEvent {
    assertHmac(ctx.secret, input.rawBody, input.headers['x-gpr-signature']);
    return this.unavailable();
  }
}
