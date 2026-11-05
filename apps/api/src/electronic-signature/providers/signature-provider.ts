/**
 * GPR-FE — interfaz universal de integración con proveedores de firma electrónica.
 *
 * Cada proveedor (MOCK local o uno real futuro) implementa las mismas operaciones: solicitar
 * firma, consultar estado, cancelar, verificar, recuperar el documento firmado, obtener evidencias
 * y validar los eventos que envía (webhooks). GPR nunca guarda credenciales: la configuración por
 * empresa solo tiene una REFERENCIA (credentialRef / webhookSecretRef) a un secreto del entorno.
 *
 * Marco normativo a considerar al contratar un proveedor real (NO se declara cumplimiento): Ley
 * 19.799 (firma electrónica simple y avanzada, prestadores acreditados) y los requisitos de la
 * Dirección del Trabajo para documentación laboral electrónica. Su verificación es parte de la
 * validación del proveedor antes de habilitarlo.
 */
export type SignatureMode = 'FES' | 'FEA';
export type FlowMode = 'SECUENCIAL' | 'PARALELO';

export interface ProviderContext {
  providerCode: string;
  signatureMode: SignatureMode;
  environment: 'SIMULACION' | 'PRODUCCION';
  settings: Record<string, unknown> | null;
  /** Credenciales resueltas desde el entorno (nunca desde la base de datos). */
  credentials: Record<string, string> | null;
}

export interface ProviderSigner {
  participantId: string;
  stepOrder: number;
  role: string;
  action: string;
  fullName: string;
  rut: string | null;
  email: string | null;
}

export interface SignatureSnapshot {
  requestNumber: string;
  documentNumber: string;
  documentTitle: string;
  versionNumber: number;
  versionSha256: string;
  signers: Array<{ fullName: string; rut: string | null; role: string; status: string; actedAt: string | null }>;
}

export interface ProviderRequestInput {
  requestNumber: string;
  idempotencyKey: string;
  document: { fileName: string; mimeType: string; sha256: string; content: Buffer };
  signers: ProviderSigner[];
  flow: FlowMode;
  expiresAt: Date;
}

export type ProviderEventType = 'FIRMADO' | 'RECHAZADO' | 'VENCIDO' | 'ANULADO';
export interface ProviderWebhookEvent {
  externalEventId: string;
  externalId: string;
  type: ProviderEventType;
  participantId: string | null;
  occurredAt: string;
  detail: Record<string, unknown>;
}

export interface SignatureProvider {
  readonly code: string;
  readonly name: string;
  /** false = plantilla sin integración real: todas sus operaciones se rechazan. */
  readonly implemented: boolean;
  /** true = proveedor de simulación (MOCK): sin validez jurídica. */
  readonly simulation: boolean;
  readonly supportedModes: SignatureMode[];
  /** Nombres de las credenciales que necesita (se buscan en el entorno bajo credentialRef). */
  readonly requiredCredentials: string[];

  requestSignature(ctx: ProviderContext, input: ProviderRequestInput): Promise<{ externalId: string }>;
  getStatus(ctx: ProviderContext, externalId: string): Promise<{ status: string; detail?: unknown }>;
  cancel(ctx: ProviderContext, externalId: string, reason: string): Promise<void>;
  verify(ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot): Promise<{ valid: boolean; detail: unknown }>;
  retrieveSignedDocument(ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot): Promise<{ content: Buffer; mimeType: string; fileName: string }>;
  getEvidence(ctx: ProviderContext, externalId: string, snapshot: SignatureSnapshot): Promise<Record<string, unknown>>;
  /** Valida la firma del evento entrante (lanza si es inválida) y lo traduce al formato común. */
  parseWebhook(ctx: { secret: string | null }, input: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): ProviderWebhookEvent;
}

export class ProviderUnavailableError extends Error {}
export class InvalidWebhookError extends Error {}
