import { afterEach, describe, expect, it } from 'vitest';
import { resetKeyCache } from './key-store.js';
import { accountIndex, openAccount, placeholder, plainAccount, protectAccount, revealRow, sealAccount } from './bank-crypto.js';
import { adminCookieToken, csrfFor, csrfProblem, sessionMs } from '../../auth/admin-session.js';

const KEY = 'clave-bancaria-ficticia-de-prueba-unitaria-0000';
const env = { ...process.env };
afterEach(() => { process.env = { ...env }; resetKeyCache(); });
const withKey = () => { process.env.GPR_BANK_KEY = KEY; delete process.env.GPR_KEY_FILE; resetKeyCache(); };

describe('DP-02 · cifrado del número de cuenta', () => {
  it('cifra y descifra; cada cifrado es distinto', () => {
    withKey();
    const a = sealAccount('000123456789'), b = sealAccount('000123456789');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(openAccount(a)).toBe('000123456789');
  });
  it('apagado: escribe en claro con últimos 4 (comportamiento actual)', () => {
    withKey(); delete process.env.GPR_BANK_ENCRYPTION;
    expect(protectAccount('000123456789')).toMatchObject({ accountNumber: '000123456789', accountNumberEnc: null, accountLast4: '6789' });
  });
  it('activo: la columna visible guarda solo el marcador', () => {
    withKey(); process.env.GPR_BANK_ENCRYPTION = 'on';
    const p = protectAccount('000123456789');
    expect(p.accountNumber).toBe('•••• 6789');
    expect(p.accountNumberEnc && openAccount(p.accountNumberEnc)).toBe('000123456789');
    expect(p.accountNumberHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('activo sin clave: rechaza en vez de guardar en claro', () => {
    delete process.env.GPR_BANK_KEY; delete process.env.GPR_KEY_FILE; resetKeyCache(); process.env.GPR_BANK_ENCRYPTION = 'on';
    expect(() => protectAccount('000123456789')).toThrow(/clave bancaria/);
  });
  it('el índice ciego reconoce la misma cuenta con otro formato', () => {
    withKey();
    expect(accountIndex('000 1234.56789')).toBe(accountIndex('000123456789'));
    expect(accountIndex('000123456780')).not.toBe(accountIndex('000123456789'));
  });
  it('lectura compatible con filas en claro y cifradas; nunca expone columnas técnicas', () => {
    withKey();
    expect(plainAccount({ accountNumber: '000111' })).toBe('000111');
    const enc = sealAccount('000222333444');
    const r = revealRow({ id: 'x', accountNumber: placeholder('000222333444'), accountNumberEnc: enc, accountNumberHash: 'h' });
    expect(r).toEqual({ id: 'x', accountNumber: '000222333444' });
  });
  it('otra clave no descifra (texto alterado o clave distinta)', () => {
    withKey(); const enc = sealAccount('000222333444');
    process.env.GPR_BANK_KEY = 'otra-clave-bancaria-ficticia-de-prueba-unitaria-1'; resetKeyCache();
    expect(() => openAccount(enc)).toThrow();
  });
});

describe('DP-02 · sesión administrativa por cookie', () => {
  const req = (method: string, headers: Record<string, string>) => ({ method, headers });
  it('apagada: la cookie se ignora', () => {
    delete process.env.ADMIN_COOKIE_AUTH;
    expect(adminCookieToken(req('GET', { cookie: 'gpr_admin_sid=abc' }))).toBeNull();
  });
  it('activa: usa la cookie salvo que venga Bearer', () => {
    process.env.ADMIN_COOKIE_AUTH = 'on';
    expect(adminCookieToken(req('GET', { cookie: 'gpr_admin_sid=abc' }))).toBe('abc');
    expect(adminCookieToken(req('GET', { cookie: 'gpr_admin_sid=abc', authorization: 'Bearer xyz' }))).toBeNull();
  });
  it('CSRF: consultas libres; escrituras exigen el token firmado de esa sesión', () => {
    process.env.ADMIN_COOKIE_AUTH = 'on'; process.env.JWT_SECRET = 'secreto-ficticio-de-prueba-unitaria-de-32-caracteres';
    const c = { cookie: 'gpr_admin_sid=tok1' };
    expect(csrfProblem(req('GET', c))).toBeNull();
    expect(csrfProblem(req('POST', c))).toMatch(/Falta/);
    expect(csrfProblem(req('POST', { ...c, 'x-gpr-csrf': csrfFor('tok2') }))).toMatch(/inválido/);
    expect(csrfProblem(req('DELETE', { ...c, 'x-gpr-csrf': csrfFor('tok1') }))).toBeNull();
    expect(csrfProblem(req('POST', { authorization: 'Bearer tok1' }))).toBeNull();
  });
  it('duración de la sesión desde JWT_EXPIRES_IN', () => {
    expect(sessionMs('8h')).toBe(28_800_000); expect(sessionMs('30m')).toBe(1_800_000); expect(sessionMs('3600')).toBe(3_600_000); expect(sessionMs('raro')).toBe(28_800_000);
  });
});
