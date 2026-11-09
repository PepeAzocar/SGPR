#!/usr/bin/env node
// DP-02: cifra en la base los números de cuenta bancaria existentes (EmployeeBankAccount), con el mismo
// formato que src/common/security/bank-crypto.ts. Todo ocurre en UNA transacción: si un registro no
// verifica, no se modifica ninguno. Las instrucciones de pago y transferencias históricas NO se tocan.
//   GPR_KEY_FILE=... DATABASE_URL=... node scripts/encrypt-bank-accounts.mjs              simulación
//   GPR_KEY_FILE=... DATABASE_URL=... node scripts/encrypt-bank-accounts.mjs --aplicar
//   GPR_KEY_FILE=... DATABASE_URL=... node scripts/encrypt-bank-accounts.mjs --verificar
//   GPR_KEY_FILE=... DATABASE_URL=... node scripts/encrypt-bank-accounts.mjs --revertir   (vuelve a dejarlas en claro)
// La «huella del conjunto» (SHA-256 de todos los números, truncado) permite comprobar que cifrar y revertir
// conservan exactamente los mismos números sin mostrarlos.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const mode = { '--aplicar': 'aplicar', '--verificar': 'verificar', '--revertir': 'revertir' }[process.argv[2]] ?? 'simular';
const file = process.env.GPR_KEY_FILE ? JSON.parse(readFileSync(process.env.GPR_KEY_FILE, 'utf8')) : {};
const m = file.bank ?? process.env.GPR_BANK_KEY;
if (!m || m.length < 32 || !process.env.DATABASE_URL) { console.error('Requiere GPR_KEY_FILE (clave «bank») o GPR_BANK_KEY, y DATABASE_URL'); process.exit(2); }
const derive = (purpose) => Buffer.from(hkdfSync('sha256', m, 'gpr-bank', purpose, 32));
const K = derive('cuenta-v1'), KI = derive('indice-cuenta-v1');
const norm = (n) => n.replace(/[\s.]/g, '');
const last4 = (n) => norm(n).slice(-4);
const seal = (p) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', K, iv); const e = Buffer.concat([c.update(p, 'utf8'), c.final()]); return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${e.toString('base64url')}`; };
const open = (b) => { const [v, iv, tag, e] = b.split('.'); if (v !== 'v1') throw new Error('formato'); const d = createDecipheriv('aes-256-gcm', K, Buffer.from(iv, 'base64url')); d.setAuthTag(Buffer.from(tag, 'base64url')); return Buffer.concat([d.update(Buffer.from(e, 'base64url')), d.final()]).toString('utf8'); };
const index = (p) => createHmac('sha256', KI).update(norm(p).toUpperCase()).digest('hex');
const setPrint = (rows) => createHash('sha256').update(rows.map((r) => `${r.id}:${r.plain}`).sort().join('\n')).digest('hex').slice(0, 16);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query('BEGIN');
  const { rows } = await db.query('SELECT id, "accountNumber", "accountNumberEnc" FROM "EmployeeBankAccount" ORDER BY id FOR UPDATE');
  const all = [];
  let changed = 0, already = 0, bad = 0;
  for (const r of rows) {
    let plain;
    if (r.accountNumberEnc) {
      try { plain = open(r.accountNumberEnc); } catch { bad++; console.error(`NO DESCIFRA: cuenta ${r.id}`); continue; }
      if (last4(plain) !== last4(r.accountNumber)) { bad++; console.error(`ÚLTIMOS DÍGITOS NO COINCIDEN: cuenta ${r.id}`); }
    } else plain = r.accountNumber;
    all.push({ id: r.id, plain });
    if (mode === 'aplicar' || mode === 'simular') {
      if (r.accountNumberEnc) { already++; continue; }
      const enc = seal(plain);
      if (open(enc) !== plain) { bad++; console.error(`Verificación fallida: cuenta ${r.id}`); continue; }
      if (mode === 'aplicar') await db.query('UPDATE "EmployeeBankAccount" SET "accountNumber" = $2, "accountNumberEnc" = $3, "accountNumberHash" = $4, "accountLast4" = $5 WHERE id = $1', [r.id, `•••• ${last4(plain)}`, enc, index(plain), last4(plain)]);
      changed++;
    } else if (mode === 'revertir') {
      if (!r.accountNumberEnc) { already++; continue; }
      await db.query('UPDATE "EmployeeBankAccount" SET "accountNumber" = $2, "accountNumberEnc" = NULL, "accountNumberHash" = $3, "accountLast4" = $4 WHERE id = $1', [r.id, plain, index(plain), last4(plain)]);
      changed++;
    } else if (r.accountNumberEnc) already++;
  }
  if (bad) { await db.query('ROLLBACK'); console.error(`${bad} registro(s) con error: no se modificó nada`); process.exit(1); }
  await db.query(mode === 'aplicar' || mode === 'revertir' ? 'COMMIT' : 'ROLLBACK');
  const label = { simular: 'por cifrar (simulación)', aplicar: 'cifradas', revertir: 'revertidas a claro', verificar: 'cifradas íntegras' }[mode];
  console.log(`${label}: ${mode === 'verificar' ? already : changed} · ${mode === 'revertir' ? 'ya en claro' : mode === 'verificar' ? 'en claro' : 'ya cifradas'}: ${mode === 'verificar' ? all.length - already : already} · total ${rows.length} · huella del conjunto ${setPrint(all)}`);
} catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { await db.end(); }
