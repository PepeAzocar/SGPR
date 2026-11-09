#!/usr/bin/env node
// Cifra en su lugar los archivos existentes del almacenamiento privado (AES-256-GCM, mismo formato que
// common/security/file-crypto.ts). Idempotente: omite los ya cifrados. Verifica cada archivo antes de
// reemplazarlo y deja un manifiesto con el SHA-256 del contenido (que no cambia).
//   GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta>               simulación
//   GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> --aplicar     cifra
//   GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> --verificar   descifra en memoria todo y compara con los manifiestos
//   GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> --descifrar   reversión: deja los archivos en claro
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAGIC = Buffer.from('GPRENC01');
const [, , root, flag] = process.argv;
const mode = { '--aplicar': 'aplicar', '--verificar': 'verificar', '--descifrar': 'descifrar' }[flag] ?? 'simular';
const file = process.env.GPR_KEY_FILE ? JSON.parse(readFileSync(process.env.GPR_KEY_FILE, 'utf8')) : {};
const m = file.storage ?? process.env.GPR_STORAGE_KEY;
if (!root || !m || m.length < 32) { console.error('Uso: GPR_KEY_FILE=... node scripts/encrypt-storage.mjs <carpeta> [--aplicar|--verificar|--descifrar]'); process.exit(2); }
const key = Buffer.from(hkdfSync('sha256', m, 'gpr-storage', 'documentos-v1', 32));
const isManifest = (p) => /MANIFIESTO_CIFRADO_[^\\/]*\.sha256$/.test(p);
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const rel = (p) => p.slice(root.length + 1).replace(/\\/g, '/');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const open = (blob) => { const d = createDecipheriv('aes-256-gcm', key, blob.subarray(8, 20)); d.setAuthTag(blob.subarray(20, 36)); return Buffer.concat([d.update(blob.subarray(36)), d.final()]); };
const replace = (p, data) => { writeFileSync(`${p}.tmp-enc`, data, { flag: 'wx' }); renameSync(`${p}.tmp-enc`, p); };
const files = walk(root).filter((p) => !p.endsWith('.tmp-enc') && !isManifest(p));

if (mode === 'verificar') {
  const expected = new Map();
  for (const p of walk(root).filter(isManifest)) for (const line of readFileSync(p, 'utf8').split('\n').filter(Boolean)) { const [h, f] = line.split(/\s{2}/); expected.set(f.replace(/\\/g, '/'), h); }
  let ok = 0, plain = 0, bad = 0;
  for (const p of files) {
    const raw = readFileSync(p);
    if (!raw.subarray(0, 8).equals(MAGIC)) { plain++; continue; }
    try { const h = sha(open(raw)); if (expected.has(rel(p)) && expected.get(rel(p)) !== h) { bad++; console.error(`HUELLA DISTINTA: ${rel(p)}`); } else ok++; }
    catch { bad++; console.error(`NO DESCIFRA (clave distinta o archivo alterado): ${rel(p)}`); }
  }
  console.log(`cifrados íntegros: ${ok} · en claro: ${plain} · con error: ${bad}`);
  process.exit(bad ? 1 : 0);
}

let done = 0, skipped = 0, failed = 0;
const manifest = [];
for (const p of files) {
  const raw = readFileSync(p);
  const encrypted = raw.subarray(0, 8).equals(MAGIC);
  if (mode === 'descifrar') {
    if (!encrypted) { skipped++; continue; }
    // Un archivo que no descifra (alterado o de otra clave) se deja intacto y se informa; el resto continúa.
    let plain; try { plain = open(raw); } catch { failed++; console.error(`NO DESCIFRA, se deja sin cambios: ${rel(p)}`); continue; }
    replace(p, plain); done++; continue;
  }
  if (encrypted) { skipped++; continue; }
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const blob = Buffer.concat([MAGIC, iv, Buffer.alloc(16), c.update(raw), c.final()]);
  c.getAuthTag().copy(blob, 20);
  if (!open(blob).equals(raw)) { console.error(`Verificación fallida, no se modifica: ${p}`); process.exit(1); }
  manifest.push(`${sha(raw)}  ${rel(p)}`);
  if (mode === 'aplicar') replace(p, blob);
  done++;
}
// El manifiesto se agrega (nunca se reemplaza): cada pasada deja constancia solo de lo que cifró.
if (mode === 'aplicar' && manifest.length) writeFileSync(join(root, `MANIFIESTO_CIFRADO_${new Date().toISOString().slice(0, 10)}.sha256`), manifest.join('\n') + '\n', { flag: 'a' });
const label = { aplicar: 'cifrados', simular: 'por cifrar (simulación)', descifrar: 'descifrados' }[mode];
console.log(`${label}: ${done} · ${mode === 'descifrar' ? 'ya en claro' : 'ya cifrados'}: ${skipped}${failed ? ` · con error: ${failed}` : ''}`);
if (failed) process.exit(1);
