/**
 * Monto en palabras para el recibo de liquidación (español de Chile, pesos enteros).
 * «un millón de pesos», «veintiún mil pesos», «ciento un pesos», «cero pesos».
 */
const UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

/** 0..999; `apocope` usa «un» / «veintiún» / «…y un» (antes de «mil», «millones» o «pesos»). */
function below1000(n: number, apocope: boolean): string {
  if (n === 0) return '';
  if (n === 100) return 'cien';
  const h = Math.floor(n / 100), r = n % 100;
  let rest = '';
  if (r < 30) rest = UNITS[r];
  else rest = TENS[Math.floor(r / 10)] + (r % 10 ? ` y ${UNITS[r % 10]}` : '');
  if (apocope) rest = rest.replace(/uno$/, 'un').replace(/veintiun$/, 'veintiún');
  return [HUNDREDS[h], rest].filter(Boolean).join(' ');
}

function below1e6(n: number, apocope: boolean): string {
  const th = Math.floor(n / 1000), r = n % 1000;
  const thousands = th === 0 ? '' : th === 1 ? 'mil' : `${below1000(th, true)} mil`;
  return [thousands, below1000(r, apocope)].filter(Boolean).join(' ');
}

export function numberToWords(value: number, apocope = true): string {
  if (!Number.isFinite(value)) throw new Error('Monto inválido');
  const n = Math.round(Math.abs(value));
  if (n === 0) return 'cero';
  if (n >= 1e12) throw new Error('Monto fuera de rango');
  const millions = Math.floor(n / 1e6), r = n % 1e6;
  const m = millions === 0 ? '' : millions === 1 ? 'un millón' : `${below1e6(millions, true)} millones`;
  const words = [m, below1e6(r, apocope)].filter(Boolean).join(' ');
  return value < 0 ? `menos ${words}` : words;
}

/** «Cuatro millones … pesos»; con millones exactos, «… millones de pesos». */
export function pesosInWords(value: number): string {
  const n = Math.round(Math.abs(value));
  const words = numberToWords(value);
  const exactMillions = n >= 1e6 && n % 1e6 === 0;
  const text = `${words} ${exactMillions ? 'de ' : ''}${n === 1 ? 'peso' : 'pesos'}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
