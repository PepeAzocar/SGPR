#!/usr/bin/env node
// Custodia de claves de GPR (DP-02). Las claves de cifrado (documentos, respaldos y cuentas bancarias)
// viven en un archivo JSON FUERA del repositorio y de las carpetas de datos y respaldos (GPR_KEY_FILE).
// Para recuperarlas sin que una sola persona las tenga, el archivo se divide en partes con el esquema
// de umbral de Shamir sobre GF(256): con «umbral» partes cualesquiera se reconstruye; con menos, no se
// obtiene ninguna información.
//   node scripts/key-custody.mjs generar     <archivo_claves>
//   node scripts/key-custody.mjs huella      <archivo_claves>
//   node scripts/key-custody.mjs verificar   <archivo_claves>
//   node scripts/key-custody.mjs dividir     <archivo_claves> <carpeta_salida> [partes=3] [umbral=2]
//   node scripts/key-custody.mjs reconstruir <archivo_salida> <parte1> <parte2> [...]
// Nunca imprime una clave: solo huellas (SHA-256 truncado) para identificarlas.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const KEYS = ['storage', 'backup', 'bank'];
const fail = (m) => { console.error(m); process.exit(2); };

// ---- GF(256) (polinomio 0x11b, generador 3) ----
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x ^= (x << 1) ^ ((x & 0x80) ? 0x11b : 0); x &= 0xff; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => { if (!b) throw new Error('división por cero'); return a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0; };

export function split(secret, n, k) {
  if (k < 2 || n < k || n > 255) throw new Error('Parámetros inválidos (2 ≤ umbral ≤ partes ≤ 255)');
  const shares = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: new Uint8Array(secret.length) }));
  for (let b = 0; b < secret.length; b++) {
    const coef = [secret[b], ...randomBytes(k - 1)];
    for (const s of shares) { let acc = 0; for (let j = k - 1; j >= 0; j--) acc = mul(acc, s.x) ^ coef[j]; s.y[b] = acc; }
  }
  return shares;
}
export function combine(shares) {
  const len = shares[0].y.length, out = new Uint8Array(len);
  for (let b = 0; b < len; b++) {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      let num = 1, den = 1;
      for (let j = 0; j < shares.length; j++) if (i !== j) { num = mul(num, shares[j].x); den = mul(den, shares[i].x ^ shares[j].x); }
      acc ^= mul(shares[i].y[b], div(num, den));
    }
    out[b] = acc;
  }
  return Buffer.from(out);
}

const fingerprint = (m) => createHash('sha256').update(`gpr-huella:${m}`).digest('hex').slice(0, 16);
const fileFingerprint = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
function readKeys(path) {
  let k; try { k = JSON.parse(readFileSync(path, 'utf8')); } catch { fail('El archivo de claves no es legible o no es JSON'); }
  return k;
}
function insideProject(path) {
  const p = resolve(path).toLowerCase(), repo = resolve(import.meta.dirname, '..', '..', '..').toLowerCase();
  return p.startsWith(repo);
}

const [, , mode, ...args] = process.argv;
if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('key-custody.mjs')) {
  if (mode === 'generar') {
    const [out] = args; if (!out) fail('Indique el archivo de claves');
    if (insideProject(out)) fail('El archivo de claves no puede quedar dentro del proyecto GPR (se respaldaría o versionaría junto con los datos)');
    const keys = Object.fromEntries(KEYS.map((n) => [n, randomBytes(32).toString('base64')]));
    keys.creado = new Date().toISOString();
    writeFileSync(out, JSON.stringify(keys, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`claves generadas en ${out}`); for (const n of KEYS) console.log(`  ${n.padEnd(8)} huella ${fingerprint(keys[n])}`);
  } else if (mode === 'huella' || mode === 'verificar') {
    const keys = readKeys(args[0]); let ok = true;
    for (const n of KEYS) {
      const m = keys[n];
      if (!m || m.length < 32) { console.log(`  ${n.padEnd(8)} AUSENTE o demasiado corta`); ok = false; continue; }
      let line = `  ${n.padEnd(8)} huella ${fingerprint(m)}`;
      if (mode === 'verificar') {
        const key = Buffer.from(hkdfSync('sha256', m, `gpr-${n}`, 'verificacion', 32)), iv = randomBytes(12), probe = randomBytes(64);
        const c = createCipheriv('aes-256-gcm', key, iv); const enc = Buffer.concat([c.update(probe), c.final()]);
        const d = createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(c.getAuthTag());
        const good = Buffer.concat([d.update(enc), d.final()]).equals(probe); ok &&= good; line += good ? ' · cifra y descifra' : ' · FALLA';
      }
      console.log(line);
    }
    if (mode === 'verificar' && !ok) process.exit(1);
  } else if (mode === 'dividir') {
    const [src, dir, n = '3', k = '2'] = args; if (!src || !dir) fail('Uso: dividir <archivo_claves> <carpeta_salida> [partes] [umbral]');
    const secret = readFileSync(src); readKeys(src);
    const shares = split(secret, Number(n), Number(k));
    mkdirSync(dir, { recursive: true });
    const fp = fileFingerprint(secret);
    for (const s of shares) {
      const f = join(dir, `GPR_CLAVES_PARTE_${s.x}_DE_${n}.json`);
      writeFileSync(f, JSON.stringify({ formato: 'GPR-SHAMIR-1', umbral: Number(k), partes: Number(n), indice: s.x, huellaArchivo: fp, datos: Buffer.from(s.y).toString('base64') }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log(`  parte ${s.x}/${n} → ${f}`);
    }
    console.log(`umbral ${k} de ${n} · huella del archivo ${fp}. Entregue cada parte a un custodio distinto; no las guarde juntas.`);
  } else if (mode === 'reconstruir') {
    const [out, ...parts] = args; if (!out || parts.length < 2) fail('Uso: reconstruir <archivo_salida> <parte1> <parte2> [...]');
    if (existsSync(out)) fail('El archivo de salida ya existe: no se sobrescribe');
    const sh = parts.map((p) => JSON.parse(readFileSync(p, 'utf8')));
    if (sh.some((s) => s.formato !== 'GPR-SHAMIR-1' || s.huellaArchivo !== sh[0].huellaArchivo)) fail('Las partes no pertenecen al mismo archivo de claves');
    if (new Set(sh.map((s) => s.indice)).size !== sh.length) fail('Hay partes repetidas');
    if (sh.length < sh[0].umbral) fail(`Se requieren al menos ${sh[0].umbral} partes distintas`);
    const secret = combine(sh.map((s) => ({ x: s.indice, y: Buffer.from(s.datos, 'base64') })));
    if (fileFingerprint(secret) !== sh[0].huellaArchivo) fail('La reconstrucción no coincide con la huella original: parte alterada');
    writeFileSync(out, secret, { flag: 'wx', mode: 0o600 });
    console.log(`archivo de claves reconstruido en ${out} · huella ${sh[0].huellaArchivo}`);
  } else fail('Uso: generar | huella | verificar | dividir | reconstruir (ver cabecera del script)');
}
