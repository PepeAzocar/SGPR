import { describe, expect, it } from 'vitest';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { inspectLogo, LOGO_MAX_BYTES } from './logo-image.js';
import { withCompanyLogo } from './logo-html.js';
import { toPdfImage } from '../common/pdf/pdf-image.js';
import { buildPdf, logoBox } from '../common/pdf/simple-pdf.js';

const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type, 'ascii'); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0); return Buffer.concat([len, t, data, c]); };
/** PNG RGBA w×h (filtro None), con transparencia en la primera columna. */
export function png(w: number, h: number) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; rows[o] = 120; rows[o + 1] = 60; rows[o + 2] = 20; rows[o + 3] = x === 0 ? 0 : 255; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
/** JPEG mínimo estructural (SOI, SOF0 con dimensiones, SOS, EOI). */
function jpeg(w: number, h: number, comps = 3) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 8 + 3 * comps, 8, h >> 8, h & 255, w >> 8, w & 255, comps, ...Array.from({ length: comps }, (_, i) => [i + 1, 0x11, 0]).flat()]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]), sof, Buffer.from([0xff, 0xda, 0x00, 0x02]), Buffer.from([1, 2, 3]), Buffer.from([0xff, 0xd9])]);
}
function webpLossless(w: number, h: number) {
  const body = Buffer.alloc(10); body[0] = 0x2f; body.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 1);
  const vp8l = Buffer.concat([Buffer.from('VP8L'), Buffer.from([body.length, 0, 0, 0]), body]);
  const riff = Buffer.alloc(4); riff.writeUInt32LE(4 + vp8l.length);
  return Buffer.concat([Buffer.from('RIFF'), riff, Buffer.from('WEBP'), vp8l]);
}

describe('LOGO-01 validación del logotipo por su contenido real', () => {
  it('acepta PNG, JPG/JPEG y WEBP e informa sus dimensiones', () => {
    expect(inspectLogo({ buffer: png(400, 300), originalname: 'logo.png', mimetype: 'image/png' })).toEqual({ ok: true, info: { mimeType: 'image/png', width: 400, height: 300 } });
    expect(inspectLogo({ buffer: jpeg(1000, 1000), originalname: 'logo.jpg', mimetype: 'image/jpeg' })).toEqual({ ok: true, info: { mimeType: 'image/jpeg', width: 1000, height: 1000 } });
    expect(inspectLogo({ buffer: jpeg(800, 200), originalname: 'logo.JPEG', mimetype: 'image/jpg' })).toMatchObject({ ok: true });
    expect(inspectLogo({ buffer: webpLossless(320, 120), originalname: 'logo.webp', mimetype: 'image/webp' })).toEqual({ ok: true, info: { mimeType: 'image/webp', width: 320, height: 120 } });
  });
  it('rechaza contenidos no admitidos o disfrazados', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(inspectLogo({ buffer: svg, originalname: 'logo.png', mimetype: 'image/png' })).toMatchObject({ ok: false, error: expect.stringMatching(/Formato no admitido/) });
    expect(inspectLogo({ buffer: Buffer.from('GIF89a......'), originalname: 'logo.gif', mimetype: 'image/gif' })).toMatchObject({ ok: false });
    expect(inspectLogo({ buffer: png(100, 100), originalname: 'logo.jpg', mimetype: 'image/jpeg' })).toMatchObject({ ok: false, error: expect.stringMatching(/extensi/) });
    expect(inspectLogo({ buffer: png(100, 100), originalname: 'logo.png', mimetype: 'image/webp' })).toMatchObject({ ok: false, error: expect.stringMatching(/tipo declarado/) });
    expect(inspectLogo({ buffer: Buffer.concat([png(100, 100), Buffer.from('<?php echo 1; ?>')]), originalname: 'logo.png' })).toMatchObject({ ok: false, error: expect.stringMatching(/datos adicionales/) });
    expect(inspectLogo({ buffer: png(100, 100).subarray(0, 60), originalname: 'logo.png' })).toMatchObject({ ok: false });
    expect(inspectLogo({ buffer: jpeg(100, 100).subarray(0, 20), originalname: 'logo.jpg' })).toMatchObject({ ok: false });
  });
  it('rechaza tamaños y dimensiones fuera de rango', () => {
    expect(inspectLogo({ buffer: Buffer.alloc(LOGO_MAX_BYTES + 1, 1), originalname: 'x.png' })).toMatchObject({ ok: false, error: expect.stringMatching(/tamaño máximo/) });
    expect(inspectLogo({ buffer: png(8, 8), originalname: 'x.png' })).toMatchObject({ ok: false, error: expect.stringMatching(/pequeño/) });
    expect(inspectLogo({ buffer: jpeg(7000, 100), originalname: 'x.jpg' })).toMatchObject({ ok: false, error: expect.stringMatching(/grande/) });
    expect(inspectLogo({ buffer: Buffer.alloc(0), originalname: 'x.png' })).toMatchObject({ ok: false });
  });
});

describe('LOGO-01 logotipo en los documentos', () => {
  it('HTML: inserta el logotipo proporcional al inicio del cuerpo; sin logotipo, el documento no cambia', () => {
    const html = '<!doctype html><html><body class="x"><h1>Certificado</h1></body></html>';
    const uri = `data:image/png;base64,${png(40, 20).toString('base64')}`;
    const out = withCompanyLogo(html, uri, 'Empresa');
    expect(out).toContain('<body class="x"><div class="gpr-company-logo"');
    expect(out).toContain('object-fit:contain'); expect(out).toContain('height:auto');
    expect(withCompanyLogo(html, null)).toBe(html);
    expect(withCompanyLogo(html, 'javascript:alert(1)')).toBe(html);
    expect(withCompanyLogo(html, 'data:image/svg+xml;base64,PHN2Zz4=')).toBe(html);
  });
  it('PDF mínimo: PNG con transparencia (SMask) y JPEG sin recomprimir, en la primera página', () => {
    const p = toPdfImage('image/png', png(30, 10))!;
    expect(p).toMatchObject({ width: 30, height: 10, colorSpace: 'DeviceRGB', filter: 'FlateDecode' });
    expect(p.alpha).toBeTruthy();
    const rgb = inflateSync(p.data); expect(rgb.length).toBe(30 * 10 * 3); expect([rgb[0], rgb[1], rgb[2]]).toEqual([120, 60, 20]);
    const j = jpeg(200, 100); expect(toPdfImage('image/jpeg', j)).toMatchObject({ filter: 'DCTDecode', data: j, width: 200, height: 100 });
    expect(toPdfImage('image/webp', webpLossless(20, 20))).toBeNull();
    const pdf = buildPdf({ title: 'Contrato', lines: Array.from({ length: 90 }, (_, i) => `Cláusula ${i}`), logo: { mimeType: 'image/png', data: png(30, 10) } }).toString('latin1');
    expect(pdf).toContain('/Subtype /Image'); expect(pdf).toContain('/SMask'); expect((pdf.match(/\/Im1 Do/g) ?? []).length).toBe(1);
    expect(buildPdf({ title: 'X', lines: ['uno'], logo: null }).toString('latin1')).not.toContain('/Image');
  });
  it('conserva las proporciones del logotipo (sin deformación)', () => {
    const sq = logoBox(1000, 1000), wide = logoBox(600, 100);
    expect(sq.w / sq.h).toBeCloseTo(1); expect(wide.w / wide.h).toBeCloseTo(6);
    expect(sq.h).toBeLessThanOrEqual(44); expect(wide.w).toBeLessThanOrEqual(150);
  });
});
