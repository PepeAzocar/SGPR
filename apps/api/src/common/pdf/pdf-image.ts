import { deflateSync, inflateSync } from 'node:zlib';

/**
 * LOGO-01 — Imagen para el generador PDF mínimo (simple-pdf), sin dependencias:
 * - JPEG: se incrusta tal cual (DCTDecode), sin recomprimir.
 * - PNG de 8 bits sin entrelazado (gris, RGB, paleta, con o sin transparencia): se decodifica, se separa el canal alfa
 *   como máscara suave (SMask) y se comprime sin pérdida (FlateDecode). Determinista.
 * - WEBP u otros: no se incrusta (null); el documento conserva solo su identificación corporativa.
 */
export type PdfImage = { width: number; height: number; colorSpace: 'DeviceRGB' | 'DeviceGray'; filter: 'DCTDecode' | 'FlateDecode'; data: Buffer; alpha?: Buffer; components: number };

function jpegInfo(b: Buffer): { width: number; height: number; components: number } | null {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return null;
    const m = b[o + 1];
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { o += 2; continue; }
    const len = b.readUInt16BE(o + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7), components: b[o + 9] };
    o += 2 + len;
  }
  return null;
}

function decodePng(b: Buffer): PdfImage | null {
  let o = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const idat: Buffer[] = []; let plte: Buffer | null = null, trns: Buffer | null = null;
  while (o + 8 <= b.length) {
    const len = b.readUInt32BE(o), t = b.toString('ascii', o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (t === 'IHDR') { width = d.readUInt32BE(0); height = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
    else if (t === 'PLTE') plte = d; else if (t === 'tRNS') trns = d; else if (t === 'IDAT') idat.push(d); else if (t === 'IEND') break;
    o += 12 + len;
  }
  if (depth !== 8 || interlace !== 0 || ![0, 2, 3, 4, 6].includes(type)) return null;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6];
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels, px = Buffer.alloc(stride * height);
  // Deshace los filtros PNG por fila (None, Sub, Up, Average, Paeth).
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = px.subarray(y * stride, (y + 1) * stride), up = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0, c0 = up ? up[x] : 0, c = up && x >= channels ? up[x - channels] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += c0; else if (f === 3) v += (a + c0) >> 1;
      else if (f === 4) { const p = a + c0 - c, pa = Math.abs(p - a), pb = Math.abs(p - c0), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? c0 : c; }
      row[x] = v & 0xff;
    }
  }
  const n = width * height, gray = type === 0 || type === 4;
  const color = Buffer.alloc(n * (gray ? 1 : 3)); let alpha: Buffer | null = null;
  if (type === 4 || type === 6 || (type === 3 && trns)) alpha = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    if (type === 3) {
      const idx = px[i];
      if (!plte || idx * 3 + 2 >= plte.length) return null;
      plte.copy(color, i * 3, idx * 3, idx * 3 + 3);
      if (alpha) alpha[i] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (gray) { color[i] = px[i * channels]; if (alpha) alpha[i] = px[i * channels + 1]; }
    else { px.copy(color, i * 3, i * channels, i * channels + 3); if (alpha) alpha[i] = px[i * channels + 3]; }
  }
  const opaque = alpha?.every((v) => v === 255);
  return { width, height, colorSpace: gray ? 'DeviceGray' : 'DeviceRGB', filter: 'FlateDecode', components: gray ? 1 : 3, data: deflateSync(color, { level: 9 }), ...(alpha && !opaque ? { alpha: deflateSync(alpha, { level: 9 }) } : {}) };
}

export function toPdfImage(mimeType: string, data: Buffer): PdfImage | null {
  try {
    if (mimeType === 'image/jpeg') {
      const i = jpegInfo(data);
      if (!i || ![1, 3].includes(i.components)) return null;
      return { width: i.width, height: i.height, colorSpace: i.components === 1 ? 'DeviceGray' : 'DeviceRGB', filter: 'DCTDecode', components: i.components, data };
    }
    if (mimeType === 'image/png') return decodePng(data);
  } catch { /* imagen no representable: el documento sigue sin logotipo */ }
  return null;
}
