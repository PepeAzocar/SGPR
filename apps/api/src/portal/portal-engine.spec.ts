import { addYears, addMonths, monthsAndDays, isDay } from './engine/days.js';
import { businessToCalendar, countBusinessDays } from './engine/calendar.js';
import { annualities, computeBalance, imputeFifo, progressiveDays, proportional, type VacationNorms } from './engine/vacation-engine.js';
import { annualityStartFor, capCheck, compensatoryBalance, dailyMinutesFor, expiryFor, restMinutesFor } from './engine/compensatory-engine.js';
import { base32Decode, base32Encode, decryptSecret, encryptSecret, totpAt, verifyTotp, emailHash } from './security/portal-crypto.js';
import { RateLimiter } from './security/rate-limit.js';
import { canonical, eventHash } from './services/portal-audit.service.js';
import { newVerificationCode, normalizeCode, seniority } from './services/certificates.service.js';
import { parseCookies } from './portal-config.js';

const N: VacationNorms = { baseDays: 15, extremeZoneDays: 20, progThresholdYears: 10, progEveryYears: 3, progMaxPreviousYears: 10, proportionalMonths: 12 };
const H2026 = [{ date: '2026-09-18', name: 'Independencia' }, { date: '2026-09-19', name: 'Glorias del Ejército' }, { date: '2026-12-08', name: 'Inmaculada' }, { date: '2026-12-25', name: 'Navidad' }];

describe('Portal — fechas civiles', () => {
  it('aniversarios y meses sin desplazamientos de zona horaria (29 de febrero)', () => {
    expect(addYears('2024-02-29', 1)).toBe('2025-02-28');
    expect(addYears('2024-02-29', 4)).toBe('2028-02-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthsAndDays('2026-01-15', '2026-03-20')).toEqual({ months: 2, days: 5 });
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2028-02-29')).toBe(true);
  });
});

describe('Calendario de días hábiles (art. 69)', () => {
  it('excluye sábados, domingos y festivos', () => {
    // 14 al 25 de septiembre de 2026: 10 días de lunes a viernes, menos el viernes 18 (festivo).
    const r = countBusinessDays('2026-09-14', '2026-09-25', H2026);
    expect(r.businessDays).toBe(9);
    expect(r.calendarDays).toBe(12);
    expect(r.excluded.map((e) => e.reason)).toEqual(['FERIADO', 'SABADO', 'DOMINGO']);
  });
  it('convierte hábiles a corridos desde el día siguiente al término', () => {
    // Término el viernes 11-09-2026: 5 hábiles = 14,15,16,17 y 21 (18 festivo, 19 sábado, 20 domingo) → 10 corridos.
    const r = businessToCalendar('2026-09-11', 5, H2026);
    expect(r.calendarDays).toBe(10);
    expect(r.lastDay).toBe('2026-09-21');
    expect(businessToCalendar('2026-09-11', 2.5, H2026).calendarDays).toBe(4.5);
  });
});

describe('Feriado legal (arts. 67 a 73)', () => {
  it('feriado progresivo: un día por cada tres años después de diez, con tope de años anteriores', () => {
    expect(progressiveDays(9, 0, N)).toBe(0);
    expect(progressiveDays(12, 0, N)).toBe(0);
    expect(progressiveDays(13, 0, N)).toBe(1);
    expect(progressiveDays(3, 10, N)).toBe(1);
    expect(progressiveDays(3, 25, N)).toBe(1); // solo diez años anteriores son computables
    expect(progressiveDays(19, 0, N)).toBe(3);
  });
  it('anualidades adquiridas y en curso; zona extrema 20 días', () => {
    const a = annualities('2024-03-01', '2026-11-06', null, 0, N, false);
    expect(a.map((x) => x.status)).toEqual(['ADQUIRIDA', 'ADQUIRIDA', 'EN_CURSO']);
    expect(a[0].acquiredOn).toBe('2025-03-01');
    expect(a[0].to).toBe('2025-02-28');
    expect(annualities('2024-03-01', '2026-11-06', null, 0, N, true)[0].totalDays).toBe(20);
  });
  it('anualidades acotadas por el término de un contrato a plazo fijo', () => {
    const a = annualities('2025-01-01', '2027-06-01', '2025-12-31', 0, N, false);
    expect(a).toHaveLength(1);
    expect(a[0].status).toBe('EN_CURSO');
  });
  it('proporcional: 1,25 días por mes y treintavos por día', () => {
    expect(proportional('2026-01-01', '2026-07-01', 15, N)).toBe(7.5);
    expect(proportional('2026-01-01', '2026-01-16', 15, N)).toBe(0.63);
  });
  it('distingue adquirido, devengado, disfrutado, comprometido, en solicitud y disponible', () => {
    const b = computeBalance({
      reference: '2024-01-01', asOf: '2026-07-01', contractEnd: null, previousYears: 0, norms: N, extremeZone: false, adjustments: [],
      consumptions: [
        { id: '1', number: 'A', startDate: '2025-02-03', endDate: '2025-02-14', businessDays: 10, status: 'APROBADA', elapsedBusinessDays: 10 },
        { id: '2', number: 'B', startDate: '2026-08-03', endDate: '2026-08-07', businessDays: 5, status: 'APROBADA', elapsedBusinessDays: 0 },
        { id: '3', number: 'C', startDate: '2026-09-01', endDate: '2026-09-02', businessDays: 2, status: 'ENVIADA', elapsedBusinessDays: 0 },
      ],
    });
    expect(b.acquired).toBe(30);
    expect(b.enjoyed).toBe(10);
    expect(b.committed).toBe(5);
    expect(b.inRequest).toBe(2);
    expect(b.available).toBe(13);
    expect(b.accrued).toBe(7.54); // 6 meses + 1 día (el día de corte se cuenta)
    expect(b.advanced).toBe(0);
    expect(b.accumulatedPeriods).toBe(1);
  });
  it('días anticipados cuando lo usado supera lo adquirido; nunca elimina días acumulados', () => {
    const b = computeBalance({ reference: '2026-01-01', asOf: '2026-07-01', contractEnd: null, previousYears: 0, norms: N, extremeZone: false, adjustments: [], consumptions: [{ id: '1', number: 'A', startDate: '2026-05-04', endDate: '2026-05-08', businessDays: 5, status: 'APROBADA', elapsedBusinessDays: 5 }] });
    expect(b.acquired).toBe(0);
    expect(b.advanced).toBe(5);
    expect(b.available).toBe(-5);
    expect(b.advanceCapacity).toBe(2.54);
    const acc = computeBalance({ reference: '2022-01-01', asOf: '2026-07-01', contractEnd: null, previousYears: 0, norms: N, extremeZone: false, adjustments: [], consumptions: [] });
    expect(acc.acquired).toBe(60);
    expect(acc.accumulatedPeriods).toBe(4);
    expect(acc.warnings.join(' ')).toMatch(/no se pierden/);
  });
  it('imputación FIFO: saldo inicial, anualidad más antigua (base y progresivo) y anticipados', () => {
    const a = annualities('2012-01-01', '2026-02-01', null, 0, N, false);
    expect(a.find((x) => x.index === 13)?.progressiveDays).toBe(1);
    const parts = imputeFifo(a, 3, 0, 5);
    expect(parts[0]).toMatchObject({ bucket: 'SALDO_INICIAL_Y_AJUSTES', days: 3 });
    expect(parts[1]).toMatchObject({ bucket: 'BASE', annuality: 1, days: 2 });
    const all = imputeFifo(annualities('2025-01-01', '2026-02-01', null, 0, N, false), 0, 10, 8);
    expect(all).toEqual([{ bucket: 'BASE', annuality: 1, days: 5, anticipated: false }, { bucket: 'ANTICIPADO', annuality: 2, days: 3, anticipated: true }]);
  });
  it('los ajustes aprobados suman o restan al derecho adquirido', () => {
    const b = computeBalance({ reference: '2025-06-01', asOf: '2026-07-01', contractEnd: null, previousYears: 0, norms: N, extremeZone: false, consumptions: [], adjustments: [{ days: 4.5, kind: 'SALDO_INICIAL', effectiveDate: '2025-06-01' }, { days: -1, kind: 'AJUSTE_SALDO', effectiveDate: '2026-01-01' }] });
    expect(b.acquired).toBe(18.5);
  });
});

describe('Descanso compensatorio (art. 32, Ley 21.561)', () => {
  const DC = { factor: 1.5, maxDaysPerAnnuality: 5, useMonths: 6, noticeDays: null };
  it('convierte horas a descanso y respeta el tope de 5 días hábiles por anualidad', () => {
    expect(restMinutesFor(120, 1.5)).toBe(180);
    expect(dailyMinutesFor(45)).toBe(540);
    expect(annualityStartFor('2025-03-10', '2026-03-09')).toBe('2025-03-10');
    expect(annualityStartFor('2025-03-10', '2026-03-10')).toBe('2026-03-10');
    const existing = [{ id: 'a', workDate: '2025-04-01', restMinutes: 540 * 4, dailyMinutes: 540, annualityStart: '2025-03-10', expiresAt: null }];
    expect(capCheck(existing, '2025-03-10', 540, 540, DC).allowed).toBe(true);
    expect(capCheck(existing, '2025-03-10', 541, 540, DC).allowed).toBe(false);
    expect(capCheck(existing, '2026-03-10', 540 * 5, 540, DC).allowed).toBe(true);
    expect(expiryFor('2026-01-31', DC)).toBe('2026-07-31');
  });
  it('saldo en jornadas completas, vencidos informados (no eliminados) y sin descontar del feriado', () => {
    const credits = [
      { id: 'a', workDate: '2026-01-10', restMinutes: 540, dailyMinutes: 540, annualityStart: '2025-03-10', expiresAt: '2026-07-10' },
      { id: 'b', workDate: '2026-09-10', restMinutes: 1080, dailyMinutes: 540, annualityStart: '2026-03-10', expiresAt: '2027-03-10' },
    ];
    const b = compensatoryBalance(credits, [{ businessDays: 1, status: 'ENVIADA', startDate: '2026-11-20' }], 540, '2026-11-06');
    expect(b.expiredDays).toBe(1);
    expect(b.availableDays).toBe(1);
    expect(b.pendingMinutes).toBe(540);
    const used = compensatoryBalance(credits, [{ businessDays: 1, status: 'APROBADA', startDate: '2026-02-02' }], 540, '2026-11-06');
    expect(used.expiredDays).toBe(0);
    expect(used.availableDays).toBe(2);
  });
});

describe('Seguridad del portal', () => {
  it('TOTP según los vectores de prueba del RFC 6238 (SHA-1)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, 1)).toBe('287082');
    expect(totpAt(secret, 37037036)).toBe('081804');
    expect(verifyTotp(secret, '081804', null, 1111111109 * 1000)).toBe(37037036);
    // Un código ya usado (mismo intervalo) no se acepta otra vez.
    expect(verifyTotp(secret, '081804', 37037036, 1111111109 * 1000)).toBeNull();
    expect(verifyTotp(secret, '12345', null)).toBeNull();
  });
  it('el secreto MFA se guarda cifrado (AES-GCM) y detecta alteraciones', () => {
    process.env.PORTAL_MFA_KEY = 'clave-de-prueba-para-mfa-0123456789';
    const enc = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(enc).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(enc)).toBe('JBSWY3DPEHPK3PXP');
    const parts = enc.split('.');
    parts[3] = Buffer.from('otro').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
  it('el correo de un intento se registra como hash (sin revelar el correo)', () => {
    expect(emailHash(' Persona@Empresa.cl ')).toBe(emailHash('persona@empresa.cl'));
    expect(emailHash('a@b.cl')).not.toContain('a@b.cl');
  });
  it('limitación de solicitudes por ventana', () => {
    const r = new RateLimiter(3, 1000);
    r.hit('x', 0); r.hit('x', 10); r.hit('x', 20);
    expect(() => r.hit('x', 30)).toThrow(/Demasiadas solicitudes/);
    expect(() => r.hit('x', 1500)).not.toThrow();
  });
  it('lectura de cookies tolerante a cookies mal formadas', () => {
    expect(parseCookies('a=1; gpr_portal_sid=abc%2Fd; b')).toEqual({ a: '1', gpr_portal_sid: 'abc/d' });
    expect(parseCookies(undefined)).toEqual({});
  });
  it('cadena de auditoría: el hash depende del evento anterior y no del orden de las claves', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    const h1 = eventHash(null, { x: 1, y: 2 });
    expect(eventHash(null, { y: 2, x: 1 })).toBe(h1);
    expect(eventHash(h1, { x: 1, y: 2 })).not.toBe(h1);
  });
});

describe('Certificados', () => {
  it('antigüedad en años, meses y días', () => {
    expect(seniority('2020-03-15', '2026-11-06')).toEqual({ years: 6, months: 7, days: 22 });
    expect(seniority('2026-10-01', '2026-11-06')).toEqual({ years: 0, months: 1, days: 5 });
  });
  it('códigos de verificación legibles y normalizables', () => {
    const c = newVerificationCode();
    expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(normalizeCode(c.toLowerCase().replace(/-/g, ' '))).toBe(c);
  });
});
