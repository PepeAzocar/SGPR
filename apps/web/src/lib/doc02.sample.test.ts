// DOC-02 — Ejemplo de ficha OFICIAL aprobada y firmada en AMBIENTE DE PRUEBAS. Solo se ejecuta con DOC02_CTX (lo prepara
// apps/api/test/doc02-sample.mjs sobre una copia gpr_tmp_*): compone la ficha con el generador real, la firma con TOTP y
// descarga el original conservado por Gestión Documental.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildPositionPdf, type FichaDocument, type PositionDetail } from './positionPdf';

const ctxFile = process.env.DOC02_CTX;
describe.runIf(!!ctxFile)('DOC-02 ejemplo de ficha oficial firmada', () => {
  it('aprueba, firma y recupera la ficha oficial conservada', async () => {
    const c = JSON.parse(fs.readFileSync(ctxFile!, 'utf8'));
    const pc = await import(pathToFileURL(path.join(c.dist, 'portal/security/portal-crypto.js')).href);
    const H = (t: string) => ({ Authorization: `Bearer ${t}` });
    const p = await (await fetch(`${c.base}/positions/${c.positionId}`, { headers: H(c.opToken) })).json() as PositionDetail;
    const pre = await (await fetch(`${c.base}/positions/${c.positionId}/document`, { headers: H(c.opToken) })).json() as FichaDocument;
    fs.writeFileSync(path.join(c.out, `Ficha_${p.code}_v${c.version}_PRELIMINAR_pruebas.pdf`), Buffer.from(buildPositionPdf(p, { doc: pre, verifyBaseUrl: 'http://localhost:5173' }).output('arraybuffer')));
    const it0 = await (await fetch(`${c.base}/positions/${c.positionId}/versions/${c.version}/signature-intent`, { method: 'POST', headers: H(c.aprToken) })).json() as { intentId: string; prospective: FichaDocument & { finalIssue: { signedAt: string } } };
    expect(it0.prospective).toBeTruthy();
    const bytes = buildPositionPdf(p, { doc: it0.prospective, verifyBaseUrl: 'http://localhost:5173', issuedAt: new Date(it0.prospective.finalIssue.signedAt) }).output('arraybuffer');
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type: 'application/pdf' }), 'ficha.pdf'); fd.append('intentId', it0.intentId); fd.append('declaration', 'true');
    fd.append('totp', pc.totpAt(c.secret, pc.totpStep()));
    const r = await fetch(`${c.base}/positions/${c.positionId}/versions/${c.version}/approve-sign`, { method: 'POST', headers: H(c.aprToken), body: fd });
    const body = await r.json();
    expect(r.status, JSON.stringify(body)).toBe(201);
    const dl = await fetch(`${c.base}/positions/${c.positionId}/versions/${c.version}/official-pdf`, { headers: H(c.opToken) });
    const off = Buffer.from(await dl.arrayBuffer());
    expect(off.equals(Buffer.from(bytes))).toBe(true);
    fs.writeFileSync(path.join(c.out, `Ficha_${p.code}_v${c.version}_OFICIAL_firmada_pruebas.pdf`), off);
  }, 60000);
});
