/**
 * Dominio RUT/RUN chileno (Módulo 11). Única implementación del algoritmo en el
 * backend: Persona, previsión, transferencias bancarias, integraciones y
 * archivos externos deben reutilizar estas funciones, nunca reimplementarlas.
 *
 * Formato canónico de almacenamiento: cuerpo sin puntos ni ceros a la izquierda,
 * guion y DV en mayúscula (ej. "12345678-K"). Presentación: formatRut().
 */

export function cleanRut(rut: string): string {
  return rut.replace(/[.\s]/g, '').toUpperCase();
}

export function computeVerifierDigit(body: string): string {
  let sum = 0;
  let multiplier = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  const remainder = 11 - (sum % 11);
  if (remainder === 11) return '0';
  if (remainder === 10) return 'K';
  return String(remainder);
}

export type RutCheck =
  | { valid: true; body: string; dv: string; normalized: string }
  | { valid: false; reason: 'FORMAT' | 'DV'; expectedDv?: string };

/**
 * Analiza un RUT ingresado con o sin puntos, con o sin guion, con DV numérico
 * o K/k. Distingue formato inválido de dígito verificador inconsistente para
 * poder informar al usuario con precisión.
 */
export function checkRut(input: string): RutCheck {
  const clean = cleanRut(input);
  const match = /^(\d{1,9})-?([\dK])$/.exec(clean);
  if (!match) return { valid: false, reason: 'FORMAT' };
  const body = match[1].replace(/^0+/, '');
  if (!body) return { valid: false, reason: 'FORMAT' };
  const expectedDv = computeVerifierDigit(body);
  if (expectedDv !== match[2]) return { valid: false, reason: 'DV', expectedDv };
  return { valid: true, body, dv: expectedDv, normalized: `${body}-${expectedDv}` };
}

export function isValidRut(rut: string): boolean {
  return checkRut(rut).valid;
}

/** Devuelve el RUT en formato canónico ("12345678-K") o null si no es válido. */
export function normalizeRut(rut: string): string | null {
  const result = checkRut(rut);
  return result.valid ? result.normalized : null;
}

export function formatRut(rut: string): string {
  const clean = cleanRut(rut).replace('-', '');
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  const withDots = body.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${withDots}-${dv}`;
}
