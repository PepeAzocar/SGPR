import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { derivedKey } from './key-store.js';

/**
 * DP-02: número de cuenta bancaria del colaborador cifrado en reposo. Reutiliza el formato y el índice
 * ciego de Retenciones Judiciales (rj-crypto: AES-256-GCM `v1.iv.tag.datos` + HMAC-SHA256), con una
 * clave propia («bank» en GPR_KEY_FILE o GPR_BANK_KEY) separada de la judicial.
 *
 * Interruptor GPR_BANK_ENCRYPTION=on: las cuentas nuevas o corregidas se guardan cifradas y la columna
 * accountNumber conserva solo «•••• 1234» (los usos que enmascaran siguen funcionando sin descifrar).
 * Apagado (por defecto): comportamiento actual. La lectura entiende siempre ambos formatos, de modo que
 * activar, desactivar o revertir no rompe pagos ni consultas.
 */
const KEY_PURPOSE = 'cuenta-v1';
const INDEX_PURPOSE = 'indice-cuenta-v1';
export const PLACEHOLDER = /^•••• [0-9A-Za-z-]{1,4}$/;

export const bankEncryptionOn = () => process.env.GPR_BANK_ENCRYPTION === 'on';
const key = (purpose: string) => derivedKey('bank', purpose);

function requireKey(purpose: string) {
  const k = key(purpose);
  if (!k) throw new ServiceUnavailableException('La cuenta bancaria está cifrada y falta la clave bancaria (GPR_KEY_FILE «bank» o GPR_BANK_KEY)');
  return k;
}

const normalize = (n: string) => n.replace(/[\s.]/g, '');
export const last4 = (n: string) => normalize(n).slice(-4);
export const placeholder = (n: string) => `•••• ${last4(n)}`;

export function sealAccount(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', requireKey(KEY_PURPOSE), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

export function openAccount(blob: string): string {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw new Error('Formato de cuenta cifrada desconocido');
  const d = createDecipheriv('aes-256-gcm', requireKey(KEY_PURPOSE), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}

/** Índice ciego: detecta la misma cuenta (p. ej. compartida entre personas) sin descifrar ni guardarla. */
export function accountIndex(plain: string): string | null {
  const k = key(INDEX_PURPOSE);
  return k ? createHmac('sha256', k).update(normalize(plain).toUpperCase()).digest('hex') : null;
}

/** Columnas a escribir para un número de cuenta nuevo o corregido, según el interruptor. */
export function protectAccount(plain: string) {
  if (!bankEncryptionOn()) return { accountNumber: plain, accountNumberEnc: null, accountNumberHash: accountIndex(plain), accountLast4: last4(plain) };
  return { accountNumber: placeholder(plain), accountNumberEnc: sealAccount(plain), accountNumberHash: accountIndex(plain), accountLast4: last4(plain) };
}

type Stored = { accountNumber: string; accountNumberEnc?: string | null };
/** Número completo (descifra si corresponde). */
export const plainAccount = (a: Stored) => (a.accountNumberEnc ? openAccount(a.accountNumberEnc) : a.accountNumber);

/** Fila con el número completo y sin las columnas técnicas (nunca se entrega el texto cifrado ni el índice). */
export function revealRow<T extends Stored>(row: T): Omit<T, 'accountNumberEnc' | 'accountNumberHash'> {
  const { accountNumberEnc, accountNumberHash: _h, ...rest } = row as T & { accountNumberHash?: string | null };
  return { ...rest, accountNumber: accountNumberEnc ? openAccount(accountNumberEnc) : row.accountNumber } as Omit<T, 'accountNumberEnc' | 'accountNumberHash'>;
}
export const revealNullable = <T extends Stored>(row: T | null) => (row ? revealRow(row) : null);
