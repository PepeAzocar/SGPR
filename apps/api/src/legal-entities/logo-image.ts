/**
 * LOGO-01 — Validación del logotipo corporativo por su CONTENIDO real (no por la extensión ni por el tipo declarado):
 * firma del formato, estructura mínima, dimensiones y tamaño. Formatos: PNG, JPEG y WEBP. Se rechazan SVG, GIF,
 * archivos truncados, contenido mixto (tipo declarado o extensión que no coincide con la firma) y tamaños fuera de rango.
 * El archivo aceptado se almacena intacto (no se recomprime ni se altera su diseño).
 */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_MIN_PX = 16;
export const LOGO_MAX_PX = 6000;
export type LogoMime = 'image/png' | 'image/jpeg' | 'image/webp';
export const LOGO_EXTENSIONS: Record<LogoMime, string[]> = { 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'] };
export type LogoInfo = { mimeType: LogoMime; width: number; height: number };

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(b: Buffer): LogoInfo | string {
  if (b.length < 45) return 'El archivo PNG está incompleto';
  if (b.toString('ascii', 12, 16) !== 'IHDR') return 'El archivo PNG no tiene una cabecera válida';
  // Recorre los bloques hasta IEND: un PNG truncado o con datos extra no se acepta.
  let o = 8, end = false;
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || o + 12 + len > b.length) return 'El archivo PNG está dañado';
    o += 12 + len;
    if (type === 'IEND') { end = true; break; }
  }
  if (!end) return 'El archivo PNG está incompleto';
  if (o !== b.length) return 'El archivo PNG contiene datos adicionales no permitidos';
  return { mimeType: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function jpeg(b: Buffer): LogoInfo | string {
  if (b.length < 4 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return 'El archivo JPEG está incompleto';
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return 'El archivo JPEG está dañado';
    const marker = b[o + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
    const len = b.readUInt16BE(o + 2);
    if (len < 2 || o + 2 + len > b.length) return 'El archivo JPEG está dañado';
    // SOF0..SOF15 (excepto DHT C4, JPG C8 y DAC CC): alto y ancho de la imagen.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { mimeType: 'image/jpeg', height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
    }
    if (marker === 0xda) break;
    o += 2 + len;
  }
  return 'El archivo JPEG no informa sus dimensiones';
}

function webp(b: Buffer): LogoInfo | string {
  if (b.length < 30) return 'El archivo WEBP está incompleto';
  if (b.readUInt32LE(4) + 8 !== b.length) return 'El archivo WEBP está incompleto o contiene datos adicionales';
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return 'El archivo WEBP está dañado';
    return { mimeType: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  if (kind === 'VP8L') {
    if (b[20] !== 0x2f) return 'El archivo WEBP está dañado';
    const v = b.readUInt32LE(21);
    return { mimeType: 'image/webp', width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 };
  }
  if (kind === 'VP8X') return { mimeType: 'image/webp', width: (b.readUIntLE(24, 3)) + 1, height: (b.readUIntLE(27, 3)) + 1 };
  return 'El archivo WEBP no tiene un formato reconocido';
}

/** Valida el archivo y devuelve su tipo real y dimensiones, o el motivo del rechazo. */
export function inspectLogo(file: { buffer: Buffer; originalname?: string; mimetype?: string; size?: number }): { ok: true; info: LogoInfo } | { ok: false; error: string } {
  const b = file.buffer;
  if (!b?.length) return { ok: false, error: 'Seleccione un archivo de imagen' };
  if (b.length > LOGO_MAX_BYTES) return { ok: false, error: `El logotipo supera el tamaño máximo de ${LOGO_MAX_BYTES / 1024 / 1024} MB` };
  let r: LogoInfo | string;
  if (PNG_SIG.every((x, i) => b[i] === x)) r = png(b);
  else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) r = jpeg(b);
  else if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') r = webp(b);
  else return { ok: false, error: 'Formato no admitido: el contenido del archivo no es una imagen PNG, JPG/JPEG ni WEBP' };
  if (typeof r === 'string') return { ok: false, error: r };
  const ext = (file.originalname ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (file.originalname && !LOGO_EXTENSIONS[r.mimeType].includes(ext)) return { ok: false, error: `La extensión «.${ext}» no corresponde al contenido real del archivo (${r.mimeType})` };
  const declared = (file.mimetype ?? '').toLowerCase().replace('image/jpg', 'image/jpeg');
  if (declared && declared !== 'application/octet-stream' && declared !== r.mimeType) return { ok: false, error: `El tipo declarado (${file.mimetype}) no corresponde al contenido real del archivo (${r.mimeType})` };
  if (r.width < LOGO_MIN_PX || r.height < LOGO_MIN_PX) return { ok: false, error: `El logotipo es demasiado pequeño (mínimo ${LOGO_MIN_PX} × ${LOGO_MIN_PX} píxeles)` };
  if (r.width > LOGO_MAX_PX || r.height > LOGO_MAX_PX) return { ok: false, error: `El logotipo es demasiado grande (máximo ${LOGO_MAX_PX} × ${LOGO_MAX_PX} píxeles)` };
  return { ok: true, info: r };
}
