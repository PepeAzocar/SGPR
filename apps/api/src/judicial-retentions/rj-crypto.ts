import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * RJ-02: datos de beneficiarios y cuentas cifrados en reposo con AES-256-GCM. La clave vive solo en
 * RJ_BANK_KEY (fuera del código y de Git). Sin clave el registro se rechaza: nunca se guarda en claro.
 */
function material(): string {
  const key = process.env.RJ_BANK_KEY;
  if (!key || key.length < 32) throw new ServiceUnavailableException('Falta configurar la clave de cifrado RJ_BANK_KEY');
  return key;
}
const derive = (info: string) => Buffer.from(hkdfSync('sha256', material(), 'gpr-rj', info, 32));

export function sealJson(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', derive('rj-datos-v1'), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

export function openJson<T>(blob: string): T {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw new Error('Formato de dato cifrado desconocido');
  const d = createDecipheriv('aes-256-gcm', derive('rj-datos-v1'), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8')) as T;
}

/** Índice ciego para detectar duplicados sin descifrar ni guardar el dato. */
export const blindIndex = (value: string) => createHmac('sha256', derive('rj-indice-v1')).update(value.replace(/[\s.-]/g, '').toUpperCase()).digest('hex');

export const lastFour = (account: string) => account.replace(/\s/g, '').slice(-4);
export const maskAccount = (last4: string | null | undefined) => (last4 ? `•••• ${last4}` : '—');
export const maskName = (name: string) => name.trim().split(/\s+/).map((p) => `${p[0]?.toUpperCase() ?? ''}.`).join(' ');
export const maskRun = (run: string) => `••••••-${run.trim().slice(-1).toUpperCase()}`;
