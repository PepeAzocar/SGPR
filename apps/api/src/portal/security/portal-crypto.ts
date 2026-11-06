import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/** Token opaco aleatorio (256 bits) en base64url. Solo su SHA-256 se guarda en la base de datos. */
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256Hex = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const emailHash = (email: string) => sha256Hex(`gpr-portal:${email.trim().toLowerCase()}`);

// ── Cifrado del secreto MFA (AES-256-GCM, clave derivada con HKDF) ──────────────────────────────────
function mfaKey(): Buffer {
  const material = process.env.PORTAL_MFA_KEY || process.env.JWT_SECRET;
  if (!material || material === 'change-me-in-production') throw new Error('PORTAL_MFA_KEY no configurada');
  return Buffer.from(hkdfSync('sha256', material, 'gpr-portal', 'mfa-totp-secret', 32));
}
export function mfaAvailable() {
  try { mfaKey(); return true; } catch { return false; }
}
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', mfaKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}
export function decryptSecret(blob: string): string {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw new Error('Formato de secreto desconocido');
  const d = createDecipheriv('aes-256-gcm', mfaKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}

// ── TOTP (RFC 6238: HMAC-SHA1, 30 s, 6 dígitos), compatible con las aplicaciones autenticadoras ────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Base32 inválido');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(randomBytes(20));

export function totpAt(secretB32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}
export const totpStep = (now = Date.now()) => Math.floor(now / 30_000);

/**
 * Verifica un código con tolerancia de ±1 intervalo. Devuelve el intervalo aceptado, que debe ser
 * mayor al último usado (un mismo código no se acepta dos veces).
 */
export function verifyTotp(secretB32: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const cur = totpStep(now);
  for (const s of [cur - 1, cur, cur + 1]) {
    if (lastStep !== null && s <= lastStep) continue;
    if (sameHash(totpAt(secretB32, s), code)) return s;
  }
  return null;
}
export const otpauthUri = (secretB32: string, account: string, issuer = 'GPR Portal del Colaborador') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
