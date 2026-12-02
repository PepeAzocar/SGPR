// DOC-02 — Ayudante de regresión: las suites anteriores a DOC-02 registran posiciones por la API. Desde DOC-02 todo registro
// exige un documento de origen y autorización: este ayudante incorpora uno FICTICIO de prueba (solo en copias gpr_tmp_*)
// antes de cada POST /positions o PATCH /positions/:id que no lo traiga, con el mismo usuario y la fecha efectiva del
// registro. No altera la intención de la suite: si el usuario no puede incorporar el documento, la llamada original
// conserva su respuesta (403/400) propia.
import crypto from 'node:crypto';
export function withOrigin(call, base, client) {
  const today = () => new Date().toISOString().slice(0, 10);
  return async function wrapped(method, p, token, body) {
    const post = method === 'POST' && p === '/positions', patch = method === 'PATCH' && /^\/positions\/[^/]+$/.test(p);
    if (!(post || patch) || !body || body.originDocumentId !== undefined || !token) return call(method, p, token, body);
    let legalEntityId = null, positionId = null, movimiento = 'CREACION', eff = (body.effectiveDate ?? body.effectiveFrom ?? today()).slice(0, 10);
    if (post) legalEntityId = (await client.query(`select "legalEntityId" from "Department" where id = $1`, [body.departmentId ?? ''])).rows[0]?.legalEntityId ?? null;
    else {
      positionId = p.split('/')[2];
      const cur = (await client.query(`select status, "legalEntityId" from "Position" where id = $1`, [positionId])).rows[0];
      legalEntityId = cur?.legalEntityId ?? null;
      movimiento = body.status === 'INACTIVE' && cur?.status === 'ACTIVE' ? 'SUPRESION' : 'MODIFICACION';
      eff = (body.effectiveDate ?? today()).slice(0, 10);
    }
    if (!legalEntityId || !/^\d{4}-\d{2}-\d{2}$/.test(eff)) return call(method, p, token, body);
    // La autorización no puede ser futura; la fecha efectiva sí (vigencia posterior).
    const auth = eff > today() ? today() : eff;
    const fd = new FormData();
    const f = { movimiento, legalEntityId, ...(positionId ? { positionId } : {}), tipoDocumento: 'RESOLUCION', numeroDocumento: `REG-${crypto.randomBytes(5).toString('hex')}`, fechaEmision: auth, fechaAutorizacion: auth,
      fechaEfectiva: eff, autoridadNombre: 'Autoridad ficticia de prueba', autoridadCargo: 'Gerente General', modalidadFirmaOrigen: 'MANUSCRITA_DIGITALIZADA', contenidoSuficiente: 'true' };
    for (const [k, v] of Object.entries(f)) fd.append(k, v);
    fd.append('principal', new Blob([Buffer.from(`%PDF-1.4\n% documento de origen ficticio ${crypto.randomBytes(8).toString('hex')}\n%%EOF\n`)], { type: 'application/pdf' }), 'origen-ficticio.pdf');
    const r = await fetch(`${base}/position-documents/origin-documents`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
    if (r.status !== 201) return call(method, p, token, body);
    const o = await r.json();
    return call(method, p, token, { ...body, originDocumentId: o.id });
  };
}
