import { describe, expect, it } from 'vitest';
import { FIELDS, PREVIRED_FORMAT, TABLES, alpha, buildFixedLine, buildVariableLine, cellFixed, codeByName, encodeAnsi, parseFixed, splitRut, totalsOf, validateLine, type PRecord } from './previred-format.js';

const blank = (): PRecord => Object.fromEntries(FIELDS.map((f) => [f.n, f.kind === 'A' ? '' : 0]));
const worker = (over: PRecord = {}): PRecord => ({
  ...blank(), 1: 11111111, 2: '1', 3: 'PEREZ', 4: 'SOTO', 5: 'ANA MARIA', 6: 'F', 7: 0, 8: '01', 9: '092026', 11: 'AFP', 12: 0, 13: 30, 14: '00', 15: '0', 18: 'D',
  26: '05', 27: 1000000, 28: 115400, 29: 17800, 40: '000', 45: '000', 64: 1000000, 70: 70000, 75: '07', 83: '01', 84: 1000000, 90: 0, 93: 1, 94: 7200, 95: 9000,
  96: '01', 97: 1000000, 98: 9300, 100: 1000000, 101: 6000, 102: 24000, ...over,
});
const ctx = { periodStart: '2026-09-01', periodEnd: '2026-09-30', employerHasCcaf: true, employerHasMutual: true };

describe('PREV-01 · tabla de posición v101', () => {
  it('105 campos contiguos que suman 861 posiciones', () => {
    expect(FIELDS).toHaveLength(105);
    FIELDS.forEach((f, i) => { expect(f.n).toBe(i + 1); if (i) expect(f.start).toBe(FIELDS[i - 1].start + FIELDS[i - 1].len); });
    const last = FIELDS[104];
    expect(last.start + last.len - 1).toBe(PREVIRED_FORMAT.lineLength);
  });
  it('posiciones clave del documento oficial (27, 28, 29, 94, 95, 100 y 105)', () => {
    const at = (n: number) => [FIELDS[n - 1].start, FIELDS[n - 1].start + FIELDS[n - 1].len - 1];
    expect(at(27)).toEqual([175, 182]); expect(at(28)).toEqual([183, 190]); expect(at(29)).toEqual([191, 198]);
    expect(at(94)).toEqual([757, 764]); expect(at(95)).toEqual([765, 784]); expect(at(100)).toEqual([806, 813]); expect(at(105)).toEqual([842, 861]);
  });
});

describe('PREV-01 · formateo', () => {
  it('numéricos con ceros a la izquierda, alfanuméricos con blancos a la derecha, decimales 99,99', () => {
    expect(cellFixed(FIELDS[26], 960000)).toBe('00960000');
    expect(cellFixed(FIELDS[2], 'PEREZ')).toBe('PEREZ'.padEnd(30, ' '));
    expect(cellFixed(FIELDS[37], 2)).toBe('02,00');
    expect(() => cellFixed(FIELDS[26], 123456789)).toThrow(/excede/);
    expect(() => cellFixed(FIELDS[26], -1)).toThrow(/entero positivo/);
  });
  it('nombres en mayúsculas sin tildes, conservando la Ñ', () => {
    expect(alpha('Azócar Muñoz')).toBe('AZOCAR MUÑOZ');
    expect(alpha("José D'Ángelo")).toBe("JOSE D'ANGELO");
  });
  it('línea fija de 861 y lectura idéntica (exportación → importación)', () => {
    const line = buildFixedLine(worker());
    expect(line).toHaveLength(861);
    const p = parseFixed(encodeAnsi(line + '\r\n'));
    expect(p.issues).toEqual([]);
    expect(p.rows[0][27]).toBe('01000000'); expect(p.rows[0][3].trim()).toBe('PEREZ'); expect(p.rows[0][95]).toBe('9000'.padStart(20, '0'));
  });
  it('largo variable: 105 campos separados por «;», números sin ceros a la izquierda', () => {
    const v = buildVariableLine(worker());
    expect(v.split(';')).toHaveLength(105);
    expect(v.split(';')[26]).toBe('1000000');
  });
  it('la lectura detecta largo incorrecto, LF y campos numéricos inválidos', () => {
    const line = buildFixedLine(worker());
    expect(parseFixed(Buffer.from(line.slice(0, 800) + '\r\n', 'latin1')).issues.join()).toMatch(/800 posiciones/);
    expect(parseFixed(Buffer.from(line + '\n' + line + '\n', 'latin1')).issues.join()).toMatch(/CRLF/);
    expect(parseFixed(Buffer.from('X' + line.slice(1) + '\r\n', 'latin1')).issues.join()).toMatch(/campo 1/);
  });
});

describe('PREV-01 · equivalencias', () => {
  it('AFP, salud, CCAF y mutual por nombre', () => {
    expect(codeByName(TABLES.AFP, 'Habitat')).toBe('05'); expect(codeByName(TABLES.AFP, 'PlanVital')).toBe('29'); expect(codeByName(TABLES.AFP, 'AFP Provida')).toBe('08'); expect(codeByName(TABLES.AFP, 'Modelo')).toBe('34');
    expect(codeByName(TABLES.SALUD, 'Fonasa')).toBe('07'); expect(codeByName(TABLES.SALUD, 'Isapre Banmédica')).toBe('01'); expect(codeByName(TABLES.SALUD, 'Nueva Masvida')).toBe('10');
    expect(codeByName(TABLES.CCAF, 'Los Andes')).toBe('01'); expect(codeByName(TABLES.MUTUAL, 'ACHS')).toBe('01'); expect(codeByName(TABLES.MUTUAL, 'IST')).toBe('03'); expect(codeByName(TABLES.MUTUAL, 'Mutual de Seguridad CChC')).toBe('02');
    expect(codeByName(TABLES.AFP, 'AFP inexistente')).toBeNull();
  });
  it('RUT con módulo 11', () => { expect(splitRut('76.123.456-0')).toEqual({ body: '76123456', dv: '0' }); expect(splitRut('76.123.456-7')).toBeNull(); });
});

describe('PREV-01 · lógica de validación (tolerancia 0)', () => {
  it('una línea correcta no tiene errores', () => { expect(validateLine(worker(), ctx)).toEqual([]); });
  it('códigos fuera de tabla, días fuera de rango y días 0 sin movimiento', () => {
    expect(validateLine(worker({ 26: '99' }), ctx).some((i) => i.field === 26)).toBe(true);
    expect(validateLine(worker({ 13: 31 }), ctx).some((i) => i.field === 13)).toBe(true);
    expect(validateLine(worker({ 13: 0 }), ctx).some((i) => /exige un movimiento/.test(i.message))).toBe(true);
  });
  it('movimientos: fecha obligatoria y dentro del período; fecha sin código se rechaza', () => {
    expect(validateLine(worker({ 15: '3', 16: '05-09-2026', 17: '10-09-2026', 92: 900000 }), ctx)).toEqual([]);
    expect(validateLine(worker({ 15: '1' }), ctx).some((i) => i.field === 16)).toBe(true);
    expect(validateLine(worker({ 15: '1', 16: '05-08-2026' }), ctx).some((i) => /fuera del período/.test(i.message))).toBe(true);
    expect(validateLine(worker({ 16: '05-09-2026' }), ctx).some((i) => /sin código de movimiento/.test(i.message))).toBe(true);
    expect(validateLine(worker({ 15: '3', 16: '05-09-2026', 17: '10-09-2026' }), ctx).some((i) => i.field === 92)).toBe(true);
  });
  it('SIS y Ley 21.735 solo para activos (tipo 0) o invalidez parcial (9)', () => {
    expect(validateLine(worker({ 12: 1 }), ctx).some((i) => i.field === 29)).toBe(true);
    expect(validateLine(worker({ 12: 9, 29: 0 }), ctx).some((i) => i.field === 94)).toBe(false);
  });
  it('Fonasa vs Isapre, CCAF y mutual coherentes con el empleador', () => {
    expect(validateLine(worker({ 80: 70000 }), ctx).some((i) => i.field === 80)).toBe(true);
    expect(validateLine(worker({ 75: '01', 70: 0, 77: 0, 80: 70000 }), ctx).some((i) => i.field === 77)).toBe(true);
    expect(validateLine(worker({ 83: '00' }), ctx).some((i) => i.field === 83)).toBe(true);
    expect(validateLine(worker({ 96: '00' }), ctx).some((i) => i.field === 96)).toBe(true);
    expect(validateLine(worker({ 96: '00', 98: 0, 97: 0, 71: 0 }), { ...ctx, employerHasMutual: false }).some((i) => i.field === 71)).toBe(true);
  });
  it('totales de control por institución', () => {
    const t = totalsOf([worker(), worker({ 1: 22222222, 2: '2', 26: '29' })]);
    expect(t.workers).toBe(2); expect(t.afp['05'].cot).toBe(115400); expect(t.afp['29'].crp).toBe(9000); expect(t.salud['07'].obligatoria).toBe(140000); expect(t.afc.empleador).toBe(48000); expect(t.mutual['01'].cot).toBe(18600);
  });
});
