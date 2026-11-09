import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { derivedKey } from './key-store.js';

/**
 * Cifrado de archivos en reposo (AES-256-GCM). Formato: MAGIC(8) | IV(12) | TAG(16) | datos cifrados.
 * Un archivo sin la cabecera es un archivo histórico en claro y se entrega tal cual: así la activación
 * no rompe documentos existentes ni sus huellas SHA-256, que siempre se calculan sobre el contenido.
 */
export const MAGIC = Buffer.from('GPRENC01');

export const isEncrypted = (b: Buffer) => b.length > MAGIC.length + 28 && b.subarray(0, MAGIC.length).equals(MAGIC);

export function encryptBuffer(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]);
}

export function decryptBuffer(blob: Buffer, key: Buffer): Buffer {
  const iv = blob.subarray(8, 20), tag = blob.subarray(20, 36);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(blob.subarray(36)), d.final()]);
}

/** Clave de almacenamiento documental; null = cifrado no activado (se conserva el comportamiento actual). */
export const storageKey = () => derivedKey('storage', 'documentos-v1');

export function sealStored(plain: Buffer): Buffer {
  const key = storageKey();
  return key ? encryptBuffer(plain, key) : plain;
}

export function openStored(raw: Buffer): Buffer {
  if (!isEncrypted(raw)) return raw;
  const key = storageKey();
  if (!key) throw new Error('El documento está cifrado y no hay clave de almacenamiento configurada');
  return decryptBuffer(raw, key);
}
