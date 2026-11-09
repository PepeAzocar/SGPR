#!/usr/bin/env node
// Respaldo cifrado de PostgreSQL (AES-256-GCM) y su restauración. La clave vive fuera del repositorio
// (GPR_KEY_FILE con {"backup": "..."} o GPR_BACKUP_KEY). Sin clave no se genera nada en claro.
//   node scripts/secure-backup.mjs backup  <base> <archivo.backup.enc>
//   node scripts/secure-backup.mjs restore <archivo.backup.enc> <base_destino>
//   node scripts/secure-backup.mjs verify  <archivo.backup.enc>
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BIN = process.env.PG_BIN ?? 'C:/Program Files/PostgreSQL/18/bin';
const MAGIC = Buffer.from('GPRBKP01');
function key() {
  const file = process.env.GPR_KEY_FILE ? JSON.parse(readFileSync(process.env.GPR_KEY_FILE, 'utf8')) : {};
  const m = file.backup ?? process.env.GPR_BACKUP_KEY;
  if (!m || m.length < 32) { console.error('Falta la clave de respaldo (GPR_KEY_FILE o GPR_BACKUP_KEY)'); process.exit(2); }
  return Buffer.from(hkdfSync('sha256', m, 'gpr-backup', 'respaldo-v1', 32));
}
const run = (cmd, args, input) => new Promise((res, rej) => {
  const p = spawn(join(BIN, cmd), args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const out = [], err = [];
  p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
  if (input) { p.stdin.end(input); }
  p.on('close', (code) => (code === 0 ? res(Buffer.concat(out)) : rej(new Error(`${cmd} terminó con código ${code}: ${Buffer.concat(err).toString().slice(0, 300)}`))));
});
const [, , mode, a, b] = process.argv;
if (mode === 'backup') {
  const dump = await run('pg_dump.exe', ['-Fc', '-d', a]);
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(dump), c.final()]);
  writeFileSync(b, Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]), { flag: 'wx' });
  console.log(`respaldo cifrado ${b} · ${enc.length} bytes · sha256 del contenido ${createHash('sha256').update(dump).digest('hex')}`);
} else if (mode === 'restore' || mode === 'verify') {
  const raw = readFileSync(a);
  if (!raw.subarray(0, 8).equals(MAGIC)) { console.error('No es un respaldo cifrado de GPR'); process.exit(2); }
  const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(8, 20)); d.setAuthTag(raw.subarray(20, 36));
  const dump = Buffer.concat([d.update(raw.subarray(36)), d.final()]);
  const dir = mkdtempSync(join(tmpdir(), 'gpr-rst-')), file = join(dir, 'r.backup');
  writeFileSync(file, dump);
  try {
    const list = await run('pg_restore.exe', ['-l', file]);
    console.log(`integridad verificada · ${list.toString().split('\n').filter((l) => l && !l.startsWith(';')).length} objetos · sha256 ${createHash('sha256').update(dump).digest('hex')}`);
    if (mode === 'restore') { await run('pg_restore.exe', ['--no-owner', '-d', b, file]); console.log(`restaurado en ${b}`); }
  } finally { if (existsSync(file)) unlinkSync(file); }
} else { console.error('Uso: backup <base> <archivo> | restore <archivo> <base> | verify <archivo>'); process.exit(2); }
