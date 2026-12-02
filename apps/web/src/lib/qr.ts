import qrcode from 'qrcode-generator';

/**
 * DOC-01 — Matriz de módulos de un código QR (librería qrcode-generator, MIT, sin dependencias). Corrección de errores
 * nivel M; versión mínima según el largo del texto. El QR solo transporta la dirección de verificación: no es una firma.
 */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}
