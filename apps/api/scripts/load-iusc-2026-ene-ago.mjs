// LM-4 — Carga de las tablas OFICIALES del Impuesto Único (ene–ago 2026) por la API del mantenedor
// (borrador → tramos → verificación → aprobación, con lote de implementación). Fuente: SII,
// https://www.sii.cl/valores_y_fechas/impuesto_2da_categoria/impuesto2026.htm (art. 43 N° 1 LIR).
// La tabla en UTM es la misma todos los meses; se verifica contra los montos en pesos publicados por
// el SII para cada mes (límite exento y rebaja del último tramo) con la UTM aprobada en GPR.
// Uso: API_URL=http://localhost:3000/api SMOKE_TOKEN=<token de administrador> node scripts/load-iusc-2026-ene-ago.mjs
// Idempotente: omite los meses ya aprobados y no carga un mes si sus montos no cuadran con el SII.
const API = process.env.API_URL ?? 'http://localhost:3100/api', TOKEN = process.env.SMOKE_TOKEN;
const call = async (method, path, body) => { const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); let data = null; try { data = await r.json(); } catch { /* */ } return { status: r.status, data }; };

export const BRACKETS = [
  { fromUtm: '0', toUtm: '13.5', factor: '0', deductionUtm: '0' }, { fromUtm: '13.5', toUtm: '30', factor: '0.04', deductionUtm: '0.54' },
  { fromUtm: '30', toUtm: '50', factor: '0.08', deductionUtm: '1.74' }, { fromUtm: '50', toUtm: '70', factor: '0.135', deductionUtm: '4.49' },
  { fromUtm: '70', toUtm: '90', factor: '0.23', deductionUtm: '11.14' }, { fromUtm: '90', toUtm: '120', factor: '0.304', deductionUtm: '17.8' },
  { fromUtm: '120', toUtm: '310', factor: '0.35', deductionUtm: '23.32' }, { fromUtm: '310', toUtm: null, factor: '0.4', deductionUtm: '38.82' },
];
/** Montos publicados por el SII (pesos): límite del tramo exento y cantidad a rebajar del tramo 8. */
export const SII = {
  '2026-01': [941638.5, 2707733.82], '2026-02': [939748.5, 2702299.02], '2026-03': [943501.5, 2713090.98], '2026-04': [943501.5, 2713090.98],
  '2026-05': [952938, 2740226.16], '2026-06': [965331, 2775862.92], '2026-07': [967261.5, 2781414.18], '2026-08': [967261.5, 2781414.18],
};
const SOURCE = { sourceName: 'SII — Impuesto Único de Segunda Categoría 2026', sourceUrl: 'https://www.sii.cl/valores_y_fechas/impuesto_2da_categoria/impuesto2026.htm', legalReference: 'Ley sobre Impuesto a la Renta, art. 43 N° 1', sourceDocument: 'Tabla mensual publicada por el SII (en pesos, UTM del mes)' };
const BATCH = 'LM4-IUSC-2026-ENE-AGO';

export async function loadIusc() {
  const results = [];
  const existing = (await call('GET', '/legal-parameters?code=IUSC_TABLA_MENSUAL&status=APPROVED')).data ?? [];
  for (const [ym, [exempt, rebate8]] of Object.entries(SII)) {
    const from = `${ym}-01`, last = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const utm = Number((await call('GET', `/legal-parameters/resolve?code=UTM&date=${from}`)).data?.value);
    const ok = Math.abs(13.5 * utm - exempt) < 0.01 && Math.abs(38.82 * utm - rebate8) < 0.01;
    if (!ok) { results.push({ ym, status: 'NO_CUADRA', utm }); continue; }
    if ((Array.isArray(existing) ? existing : existing.items ?? []).some((p) => p.status === 'APPROVED' && String(p.effectiveFrom).slice(0, 10) === from)) { results.push({ ym, status: 'YA_APROBADA' }); continue; }
    const c = await call('POST', '/legal-parameters', { parameterCode: 'IUSC_TABLA_MENSUAL', effectiveFrom: from, effectiveTo: last, ...SOURCE, loadBatch: BATCH,
      verificationNotes: `Verificado: 13,5 UTM × ${utm} = ${exempt} y 38,82 UTM × ${utm} = ${rebate8} coinciden con la tabla en pesos del SII de ${ym}.` });
    if (c.status !== 201) { results.push({ ym, status: 'ERROR_CREAR', detail: c.data?.message }); continue; }
    const b = await call('PUT', `/legal-parameters/${c.data.id}/tax-brackets`, { brackets: BRACKETS });
    const v = await call('POST', `/legal-parameters/${c.data.id}/verify`, { notes: `Contrastada con el SII (${ym}).`, loadBatch: BATCH, verifierLabel: 'Carga LM-4 (contraste con SII)' });
    const a = await call('POST', `/legal-parameters/${c.data.id}/approve`, { loadBatch: BATCH });
    results.push({ ym, status: a.status === 201 || a.status === 200 ? 'APROBADA' : 'ERROR', id: c.data.id, steps: [b.status, v.status, a.status], detail: a.data?.message ?? v.data?.message ?? b.data?.message });
  }
  return results;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) console.log(JSON.stringify(await loadIusc(), null, 1));
