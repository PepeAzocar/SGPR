import { apiFile } from '../api/client';

/**
 * LOGO-01 — Logotipo corporativo para los documentos que se generan en el navegador (fichas PDF, informes, contratos y
 * anexos impresos). Se obtiene de la API (GET /legal-entities/:id/logo, con permisos y alcance por empresa): cada
 * documento usa SOLO el logotipo de su empresa. Para jsPDF se rasteriza a PNG conservando su proporción y resolución
 * (el archivo registrado no se modifica). Sin logotipo registrado (o sin acceso), null: el documento muestra solo la
 * identificación corporativa.
 */
export type LogoImage = { data: string; width: number; height: number; original: string; format?: 'PNG' | 'JPEG' };
const cache = new Map<string, Promise<LogoImage | null>>();

/** Lado máximo (px) de la imagen que se incrusta en los PDF del navegador. */
export const LOGO_RASTER_PX = 800;
/** Inserción del logotipo en jsPDF: misma imagen reutilizada en todas las páginas y comprimida sin pérdida (Flate). */
export const LOGO_ALIAS = 'gpr-company-logo';
export const LOGO_COMPRESSION = 'FAST' as const;
export const LOGO_ACCEPT = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** Validación previa en el navegador (la API valida además el contenido real del archivo). */
export function logoFileError(f: { name: string; size: number; type: string }): string | null {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'Formato no admitido: use PNG, JPG, JPEG o WEBP';
  if (f.type && !['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(f.type)) return `Tipo de archivo no admitido (${f.type})`;
  if (f.size > LOGO_MAX_BYTES) return 'El logotipo supera el tamaño máximo de 2 MB';
  if (!f.size) return 'El archivo está vacío';
  return null;
}
/** Tamaño de dibujo dentro de un recuadro, conservando la proporción (sin deformar). */
export function fitBox(w: number, h: number, maxW: number, maxH: number) { const k = Math.min(maxW / w, maxH / h); return { w: w * k, h: h * k }; }

const readAsDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsDataURL(blob); });
const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });

async function fetchLogo(legalEntityId: string): Promise<LogoImage | null> {
  try {
    const { blob } = await apiFile(`/legal-entities/${encodeURIComponent(legalEntityId)}/logo`);
    if (!/^image\/(png|jpeg|webp)$/.test(blob.type)) return null;
    const original = await readAsDataUrl(blob);
    const img = await loadImage(original);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    // PNG para jsPDF (admite transparencia; WEBP no es compatible con todos los visores PDF). Máximo LOGO_RASTER_PX de lado:
    // suficiente para el encabezado (≈ 600 ppp a 88 pt) sin inflar el documento. El archivo registrado no se modifica.
    const k = Math.min(1, LOGO_RASTER_PX / Math.max(w, h)), cw = Math.round(w * k), ch = Math.round(h * k);
    const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch;
    canvas.getContext('2d')!.drawImage(img, 0, 0, cw, ch);
    // Un JPEG (sin transparencia) se incrusta como JPEG de alta calidad; PNG y WEBP como PNG (conservan la transparencia).
    const jpeg = blob.type === 'image/jpeg';
    return { data: jpeg ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png'), format: jpeg ? 'JPEG' : 'PNG', width: cw, height: ch, original };
  } catch { return null; }
}

export function loadCompanyLogo(legalEntityId: string | null | undefined): Promise<LogoImage | null> {
  if (!legalEntityId) return Promise.resolve(null);
  let p = cache.get(legalEntityId);
  if (!p) { p = fetchLogo(legalEntityId); cache.set(legalEntityId, p); }
  return p;
}
/** Tras cargar, reemplazar o eliminar: los documentos siguientes usan la versión vigente. */
export function forgetCompanyLogo(legalEntityId: string) { cache.delete(legalEntityId); }
/** Empresa activa del selector general (gpr_company). */
export function activeCompanyId(): string | null { try { return localStorage.getItem('gpr_company'); } catch { return null; } }

/** Dibuja el logotipo en un documento jsPDF dentro de un recuadro, alineado a la derecha o izquierda, sin deformar. */
export function drawLogo(doc: { addImage: (d: string, f: string, x: number, y: number, w: number, h: number, alias?: string, compression?: 'FAST') => unknown }, logo: LogoImage | null, x: number, y: number, maxW: number, maxH: number, align: 'left' | 'right' = 'left'): number {
  if (!logo) return 0;
  const b = fitBox(logo.width, logo.height, maxW, maxH);
  doc.addImage(logo.data, logo.format ?? 'PNG', align === 'right' ? x - b.w : x, y, b.w, b.h, LOGO_ALIAS, LOGO_COMPRESSION);
  return b.h;
}

/** Bloque HTML de encabezado con el logotipo (documentos que se imprimen desde el navegador). */
export function logoHeaderHtml(logo: LogoImage | null, alt: string): string {
  if (!logo) return '';
  return `<div class="gpr-company-logo" style="margin:0 0 8px;line-height:0"><img src="${logo.original}" alt="${alt.replace(/[<>"&]/g, '')}" style="max-height:18mm;max-width:50mm;width:auto;height:auto;object-fit:contain;display:block"></div>`;
}
