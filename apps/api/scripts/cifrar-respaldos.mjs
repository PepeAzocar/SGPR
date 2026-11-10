#!/usr/bin/env node
// GPR · Cifrado de respaldos EXISTENTES para su copia externa (ORACLE-01).
//
// Los respaldos originales NUNCA se modifican, mueven ni borran: se leen en modo lectura y se escribe una COPIA
// cifrada en otra carpeta (fuera de la de origen). Sin --ejecutar solo simula. La clave es la de respaldos de
// DP-02 (GPR_KEY_FILE → "backup", custodiada con key-custody.mjs / Shamir 2 de 3); nunca se imprime.
//
// Formato GPRBKP02: MAGIC(8) | largo de cabecera (4, BE) | cabecera JSON | IV(12) | TAG(16) | contenido cifrado.
// AES-256-GCM; la cabecera (nombre, bytes, SHA-256 del original) va autenticada como AAD: no se puede alterar.
//
//   node scripts/cifrar-respaldos.mjs inventario <carpeta>
//   node scripts/cifrar-respaldos.mjs cifrar     <carpeta_origen> <carpeta_destino> [--ejecutar]
//   node scripts/cifrar-respaldos.mjs verificar  <archivo.gprenc | carpeta_destino> [--estructura]
//   node scripts/cifrar-respaldos.mjs restaurar-prueba <archivo.gprenc> <base_nueva_aislada>
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, isAbsolute } from 'node:path';

const MAGIC = Buffer.from('GPRBKP02');
const EXT = '.gprenc';
const BIN = process.env.PG_BIN ?? (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '/usr/pgsql-18/bin');
const exe = (n) => join(BIN, process.platform === 'win32' ? `${n}.exe` : n);
const fail = (m, code = 2) => { console.error(`ERROR: ${m}`); process.exit(code); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const isDump = (b) => b.subarray(0, 5).toString('latin1') === 'PGDMP';

function key() {
  const file = process.env.GPR_KEY_FILE ? JSON.parse(readFileSync(process.env.GPR_KEY_FILE, 'utf8')) : {};
  const m = file.backup ?? process.env.GPR_BACKUP_KEY;
  if (!m || m.length < 32) fail('Falta la clave de respaldo (GPR_KEY_FILE con "backup" o GPR_BACKUP_KEY)');
  // Misma derivación que secure-backup.mjs: una sola clave custodiada para todos los respaldos.
  return Buffer.from(hkdfSync('sha256', m, 'gpr-backup', 'respaldo-v1', 32));
}
const keyId = (k) => sha(Buffer.concat([Buffer.from('gpr-huella-respaldo:'), k])).slice(0, 16);

function encrypt(plain, name, k) {
  const header = Buffer.from(JSON.stringify({ v: 2, nombre: name, bytes: plain.length, sha256: sha(plain), cifradoEl: new Date().toISOString(), clave: keyId(k), alg: 'AES-256-GCM' }), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(header.length);
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k, iv);
  c.setAAD(Buffer.concat([MAGIC, len, header]));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, len, header, iv, c.getAuthTag(), body]);
}
function decrypt(raw, k) {
  if (!raw.subarray(0, 8).equals(MAGIC)) throw new Error('no es un respaldo cifrado GPRBKP02');
  const hl = raw.readUInt32BE(8), header = raw.subarray(12, 12 + hl), meta = JSON.parse(header.toString('utf8'));
  const iv = raw.subarray(12 + hl, 24 + hl), tag = raw.subarray(24 + hl, 40 + hl), body = raw.subarray(40 + hl);
  const d = createDecipheriv('aes-256-gcm', k, iv); d.setAAD(raw.subarray(0, 12 + hl)); d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(body), d.final()]); // falla si la clave, la cabecera o el contenido no corresponden
  if (plain.length !== meta.bytes || sha(plain) !== meta.sha256) throw new Error('el contenido no coincide con su huella');
  return { meta, plain };
}
const backups = (dir) => readdirSync(dir).filter((f) => /\.(backup|dump|sql)$/i.test(f) && statSync(join(dir, f)).isFile()).sort();
const inside = (child, parent) => { const r = relative(resolve(parent), resolve(child)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

const [, , mode, a, b] = process.argv;
const flags = new Set(process.argv.slice(2).filter((x) => x.startsWith('--')));

if (mode === 'inventario') {
  if (!a || !existsSync(a)) fail('indique la carpeta de respaldos');
  const rows = backups(a).map((f) => { const buf = readFileSync(join(a, f)); return { archivo: f, bytes: buf.length, sha256: sha(buf), formato: buf.length === 0 ? 'VACÍO (respaldo fallido)' : isDump(buf) ? 'pg_dump -Fc (SIN CIFRAR)' : buf.subarray(0, 8).toString('latin1').startsWith('GPRBKP') ? 'cifrado GPR' : 'otro (revisar)', modificado: statSync(join(a, f)).mtime.toISOString().slice(0, 19) }; });
  console.table(rows.map((r) => ({ ...r, sha256: r.sha256.slice(0, 16) + '…' })));
  console.log(`${rows.length} archivos · ${(rows.reduce((s, r) => s + r.bytes, 0) / 1048576).toFixed(1)} MB · sin cifrar: ${rows.filter((r) => r.formato.includes('SIN CIFRAR')).length} · vacíos (fallidos): ${rows.filter((r) => r.bytes === 0).length}`);
} else if (mode === 'cifrar') {
  if (!a || !b) fail('uso: cifrar <carpeta_origen> <carpeta_destino> [--ejecutar]');
  if (!existsSync(a)) fail('la carpeta de origen no existe');
  if (inside(b, a) || inside(a, b)) fail('el destino no puede estar dentro del origen (ni al revés): los originales no se tocan');
  // Solo se cifran respaldos pg_dump válidos: los vacíos (respaldos fallidos) u otros formatos se informan y se omiten.
  const all = backups(a);
  const list = all.filter((f) => { const head = readFileSync(join(a, f)).subarray(0, 5); return isDump(head); });
  for (const f of all.filter((x) => !list.includes(x))) console.log(`  OMITIDO (no es un pg_dump válido: ${statSync(join(a, f)).size === 0 ? 'vacío, respaldo fallido' : 'formato desconocido'}): ${f}`);
  const ejecutar = flags.has('--ejecutar');
  console.log(`${ejecutar ? 'CIFRANDO' : 'SIMULACIÓN (sin escribir nada; agregue --ejecutar)'} · ${list.length} respaldos · origen ${resolve(a)} → destino ${resolve(b)}`);
  if (!ejecutar) { for (const f of list) console.log(`  ${f} → ${f}${EXT}`); process.exit(0); }
  const k = key();
  mkdirSync(b, { recursive: true });
  const manifest = { generado: new Date().toISOString(), clave: keyId(k), origen: resolve(a), archivos: [] };
  for (const f of list) {
    const src = join(a, f), before = statSync(src).mtimeMs;
    const plain = readFileSync(src); // solo lectura
    const out = join(b, f + EXT);
    if (existsSync(out)) { console.log(`  omitido (ya existe): ${f}${EXT}`); continue; }
    const enc = encrypt(plain, f, k);
    writeFileSync(out, enc, { flag: 'wx', mode: 0o600 });
    const check = decrypt(readFileSync(out), k); // verificación inmediata de lo escrito
    if (check.meta.sha256 !== sha(plain) || statSync(src).mtimeMs !== before) fail(`verificación fallida en ${f}`);
    manifest.archivos.push({ original: f, sha256Original: sha(plain), bytes: plain.length, cifrado: f + EXT, sha256Cifrado: sha(enc) });
    console.log(`  OK ${f} → ${f}${EXT} (${enc.length} bytes, verificado)`);
  }
  writeFileSync(join(b, `manifiesto-${Date.now()}.json`), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(`Listo: ${manifest.archivos.length} copias cifradas y verificadas. Los originales no se modificaron.`);
} else if (mode === 'verificar') {
  if (!a || !existsSync(a)) fail('indique un archivo .gprenc o una carpeta');
  const files = statSync(a).isDirectory() ? readdirSync(a).filter((f) => f.endsWith(EXT)).map((f) => join(a, f)) : [a];
  const k = key(); let bad = 0;
  for (const f of files) {
    try {
      const { meta, plain } = decrypt(readFileSync(f), k);
      let estructura = '';
      if (flags.has('--estructura')) {
        if (!isDump(plain)) throw new Error('el contenido descifrado no es un pg_dump');
        const dir = mkdtempSync(join(tmpdir(), 'gpr-ver-')), tmp = join(dir, 'r.backup');
        try { writeFileSync(tmp, plain, { mode: 0o600 }); const r = spawnSync(exe('pg_restore'), ['-l', tmp], { encoding: 'utf8' }); if (r.status !== 0) throw new Error('pg_restore -l falló'); estructura = ` · ${r.stdout.split('\n').filter((l) => l && !l.startsWith(';')).length} entradas`; }
        finally { rmSync(dir, { recursive: true, force: true }); }
      }
      console.log(`OK    ${basename(f)} → ${meta.nombre} (${meta.bytes} bytes, SHA-256 ${meta.sha256.slice(0, 16)}…)${estructura}`);
    } catch (e) { bad++; console.log(`FALLA ${basename(f)}: ${e.message}`); }
  }
  process.exit(bad ? 1 : 0);
} else if (mode === 'restaurar-prueba') {
  if (!a || !b) fail('uso: restaurar-prueba <archivo.gprenc> <base_nueva_aislada>');
  if (/^(gpr|postgres|template[01])$/i.test(b) || !/^gpr_[a-z0-9_]*(prueba|ensayo|restaur)/i.test(b)) fail('la base destino debe ser NUEVA y aislada (gpr_..._prueba / _ensayo / _restaur...), nunca la oficial');
  const { plain } = decrypt(readFileSync(a), key());
  const dir = mkdtempSync(join(tmpdir(), 'gpr-rst-')), tmp = join(dir, 'r.backup');
  try {
    writeFileSync(tmp, plain, { mode: 0o600 });
    const c = spawnSync(exe('createdb'), [b], { encoding: 'utf8' }); if (c.status !== 0) fail(`createdb: ${c.stderr.slice(0, 200)}`);
    const r = spawnSync(exe('pg_restore'), ['-d', b, '--no-owner', '--exit-on-error', tmp], { encoding: 'utf8' }); if (r.status !== 0) fail(`pg_restore: ${r.stderr.slice(0, 300)}`);
    console.log(`Restaurado en la base aislada ${b}.`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
} else {
  console.log('Modos: inventario | cifrar (simula; --ejecutar para escribir) | verificar [--estructura] | restaurar-prueba');
  process.exit(mode ? 2 : 0);
}
