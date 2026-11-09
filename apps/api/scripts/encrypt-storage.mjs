#!/usr/bin/env node
// Cifra en su lugar los archivos existentes del almacenamiento privado (AES-256-GCM, mismo formato que
// common/security/file-crypto.ts). Idempotente: omite los ya cifrados. Verifica cada archivo antes de
// reemplazarlo y deja un manifiesto con el SHA-256 del contenido (que no cambia).
//   GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> [--aplicar]
// Sin --aplicar solo informa (simulación).
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAGIC = Buffer.from('GPRENC01');
const [, , root, flag] = process.argv;
const apply = flag === '--aplicar';
const file = process.env.GPR_KEY_FILE ? JSON.parse(readFileSync(process.env.GPR_KEY_FILE, 'utf8')) : {};
const m = file.storage ?? process.env.GPR_STORAGE_KEY;
if (!root || !m || m.length < 32) { console.error('Uso: GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> [--aplicar]'); process.exit(2); }
const key = Buffer.from(hkdfSync('sha256', m, 'gpr-storage', 'documentos-v1', 32));
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
let done = 0, skipped = 0;
const manifest = [];
for (const p of walk(root)) {
  if (p.endsWith('.tmp-enc') || /MANIFIESTO_CIFRADO_[^\/]*.sha256$/.test(p)) continue;
  const plain = readFileSync(p);
  if (plain.subarray(0, 8).equals(MAGIC)) { skipped++; continue; }
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const blob = Buffer.concat([MAGIC, iv, Buffer.alloc(16), c.update(plain), c.final()]);
  c.getAuthTag().copy(blob, 20);
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(8, 20)); d.setAuthTag(blob.subarray(20, 36));
  const back = Buffer.concat([d.update(blob.subarray(36)), d.final()]);
  if (!back.equals(plain)) { console.error(`Verificación fallida, no se modifica: ${p}`); process.exit(1); }
  manifest.push(`${createHash('sha256').update(plain).digest('hex')}  ${p.slice(root.length + 1)}`);
  if (apply) { writeFileSync(`${p}.tmp-enc`, blob, { flag: 'wx' }); renameSync(`${p}.tmp-enc`, p); }
  done++;
}
// El manifiesto se agrega (nunca se reemplaza): cada pasada deja constancia solo de lo que cifró.
if (apply && manifest.length) writeFileSync(join(root, `MANIFIESTO_CIFRADO_${new Date().toISOString().slice(0, 10)}.sha256`), manifest.join('\n') + '\n', { flag: 'a' });
console.log(`${apply ? 'cifrados' : 'por cifrar (simulación)'}: ${done} · ya cifrados: ${skipped}`);
