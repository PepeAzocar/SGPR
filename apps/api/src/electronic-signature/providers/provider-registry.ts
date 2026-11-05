import { Injectable, NotFoundException } from '@nestjs/common';
import { ExternalProviderTemplate } from './external-provider.template.js';
import { MockSignatureProvider } from './mock.provider.js';
import type { SignatureProvider } from './signature-provider.js';

/**
 * Registro de proveedores disponibles. Solo el MOCK está implementado; el proveedor externo es una
 * plantilla desactivada hasta la contratación y validación de un proveedor real.
 */
@Injectable()
export class SignatureProviderRegistry {
  private readonly providers = new Map<string, SignatureProvider>();

  constructor() {
    for (const p of [new MockSignatureProvider(), new ExternalProviderTemplate('PROVEEDOR_EXTERNO', 'Proveedor externo (por contratar)')]) {
      this.providers.set(p.code, p);
    }
  }

  get(code: string): SignatureProvider {
    const p = this.providers.get(code);
    if (!p) throw new NotFoundException(`Proveedor de firma desconocido: ${code}`);
    return p;
  }

  list() {
    return [...this.providers.values()].map((p) => ({ code: p.code, name: p.name, implemented: p.implemented, simulation: p.simulation, supportedModes: p.supportedModes, requiredCredentials: p.requiredCredentials }));
  }

  /**
   * Credenciales desde variables de entorno GPR_FE_CRED_<REF>_<NOMBRE>; jamás desde la base de
   * datos ni se devuelven al cliente (solo se informa si están presentes).
   */
  credentials(ref: string | null, names: string[]): Record<string, string> | null {
    if (!ref) return null;
    const out: Record<string, string> = {};
    for (const n of names) {
      const v = process.env[`GPR_FE_CRED_${ref.toUpperCase()}_${n}`];
      if (v) out[n] = v;
    }
    return out;
  }

  /** Secreto para validar eventos entrantes: variable GPR_FE_WEBHOOK_<REF>. */
  webhookSecret(ref: string | null) {
    return ref ? process.env[`GPR_FE_WEBHOOK_${ref.toUpperCase()}`] ?? null : null;
  }
}
