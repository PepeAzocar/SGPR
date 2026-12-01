/**
 * LOGO-01 — Encabezado corporativo de los documentos HTML que se imprimen a PDF en el servidor: inserta el logotipo
 * (data URI de la base) al inicio del cuerpo, con sus proporciones originales (object-fit: contain; nunca se estira).
 * Sin logotipo registrado el documento queda igual: solo su identificación corporativa.
 */
const SAFE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export function withCompanyLogo(html: string, dataUri: string | null | undefined, alt = 'Logotipo corporativo'): string {
  if (!dataUri || !SAFE.test(dataUri)) return html;
  const block = `<div class="gpr-company-logo" style="margin:0 0 8px;line-height:0"><img src="${dataUri}" alt="${alt.replace(/[<>"&]/g, '')}" style="max-height:18mm;max-width:50mm;width:auto;height:auto;object-fit:contain;display:block"></div>`;
  const m = /<body[^>]*>/i.exec(html);
  return m ? html.slice(0, m.index + m[0].length) + block + html.slice(m.index + m[0].length) : block + html;
}
