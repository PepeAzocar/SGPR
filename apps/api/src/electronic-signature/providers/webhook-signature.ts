import { createHmac, timingSafeEqual } from 'node:crypto';
import { InvalidWebhookError } from './signature-provider.js';

/** HMAC-SHA256 del cuerpo crudo (hex). Esquema común; cada proveedor real puede tener el suyo. */
export function hmacHex(secret: string, rawBody: Buffer | string) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** Compara en tiempo constante la firma recibida con la esperada; lanza si no coincide. */
export function assertHmac(secret: string | null, rawBody: Buffer, received: string | string[] | undefined) {
  if (!secret) throw new InvalidWebhookError('Proveedor sin secreto de eventos configurado: el evento no se acepta');
  const value = Array.isArray(received) ? received[0] : received;
  if (!value || !/^[0-9a-f]{64}$/i.test(value)) throw new InvalidWebhookError('Evento sin firma válida');
  const expected = Buffer.from(hmacHex(secret, rawBody), 'hex');
  const got = Buffer.from(value.toLowerCase(), 'hex');
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) throw new InvalidWebhookError('Firma del evento inválida');
}
