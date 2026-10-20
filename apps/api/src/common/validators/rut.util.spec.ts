import { checkRut, computeVerifierDigit, formatRut, isValidRut, normalizeRut } from './rut.util.js';

describe('rut.util (Módulo 11)', () => {
  it('calcula el DV', () => {
    expect(computeVerifierDigit('10374575')).toBe('6');
    expect(computeVerifierDigit('12345678')).toBe('5');
    expect(computeVerifierDigit('10000013')).toBe('K');
  });

  it('acepta el RUT con o sin puntos y con o sin guion, normalizándolo', () => {
    for (const input of ['12.345.678-5', '12345678-5', '123456785', '12.345.6785', ' 12345678-5 ']) {
      expect(normalizeRut(input)).toBe('12345678-5');
    }
  });

  it('acepta DV K/k y normaliza a mayúscula', () => {
    expect(normalizeRut('10.000.013-k')).toBe('10000013-K');
    expect(normalizeRut('10000013K')).toBe('10000013-K');
  });

  it('rechaza DV inconsistente informando el esperado', () => {
    expect(checkRut('12.345.678-9')).toEqual({ valid: false, reason: 'DV', expectedDv: '5' });
    expect(isValidRut('10000013-0')).toBe(false);
  });

  it('rechaza formatos inválidos', () => {
    for (const input of ['', 'abc', '12-34-5', '0-0', '1234567890-1', '12345678-X']) {
      expect(checkRut(input).valid).toBe(false);
    }
  });

  it('formatea para presentación', () => {
    expect(formatRut('12345678-5')).toBe('12.345.678-5');
  });
});
