import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GENESIS_HASH, canTransition, canonical, chainHash, isComplete, resolveCircuit, signersToEnable, verifyChain } from './rules.js';
import { MockSignatureProvider, SIMULATION_NOTICE } from './providers/mock.provider.js';
import { ExternalProviderTemplate } from './providers/external-provider.template.js';
import { SignatureProviderRegistry } from './providers/provider-registry.js';
import { hmacHex } from './providers/webhook-signature.js';

const s = (id: string, stepOrder: number, status = 'PENDIENTE', required = true) => ({ id, stepOrder, status, required });

describe('GPR-FE circuitos', () => {
  it('secuencial: habilita solo el siguiente orden cuando los obligatorios previos firmaron', () => {
    expect(signersToEnable('SECUENCIAL', [s('rep', 1), s('col', 2)])).toEqual(['rep']);
    expect(signersToEnable('SECUENCIAL', [s('rep', 1, 'FIRMADO'), s('col', 2)])).toEqual(['col']);
    expect(signersToEnable('SECUENCIAL', [s('rep', 1, 'HABILITADO'), s('col', 2)])).toEqual([]);
    // Un firmante opcional se habilita en su turno, pero no bloquea a los siguientes.
    expect(signersToEnable('SECUENCIAL', [s('visa', 1, 'PENDIENTE', false), s('col', 2)])).toEqual(['visa', 'col']);
    expect(signersToEnable('SECUENCIAL', [s('rep', 1, 'FIRMADO'), s('col', 2, 'FIRMADO')])).toEqual([]);
  });

  it('paralelo: habilita a todos los pendientes', () => {
    expect(signersToEnable('PARALELO', [s('a', 1), s('b', 1), s('c', 1, 'FIRMADO')])).toEqual(['a', 'b']);
  });

  it('completa cuando firman todos los obligatorios', () => {
    expect(isComplete([s('a', 1, 'FIRMADO'), s('b', 2, 'PENDIENTE', false)])).toBe(true);
    expect(isComplete([s('a', 1, 'FIRMADO'), s('b', 2, 'HABILITADO')])).toBe(false);
    expect(isComplete([])).toBe(false);
  });

  it('estados: los finales no cambian y el envío exige aprobación', () => {
    expect(canTransition('PENDIENTE_APROBACION', 'EN_FIRMA')).toBe(false);
    expect(canTransition('APROBADA', 'EN_FIRMA')).toBe(true);
    for (const f of ['COMPLETADA', 'RECHAZADA', 'VENCIDA', 'ANULADA']) expect(canTransition(f, 'EN_FIRMA')).toBe(false);
    expect(canTransition('ERROR', 'APROBADA')).toBe(true);
  });

  it('resuelve el circuito por categoría antes que por clase y por ámbito más específico', () => {
    const c = (id: string, extra: object) => ({ id, code: id, legalEntityId: null, laborRegimeId: null, categoryId: null, documentKind: null, active: true, ...extra });
    const circuits = [c('kind', { documentKind: 'CONTRATO' }), c('cat', { categoryId: 'cat1' }), c('catEmp', { categoryId: 'cat1', legalEntityId: 'E1' }), c('otraEmp', { categoryId: 'cat1', legalEntityId: 'E2' })];
    expect(resolveCircuit(circuits, { categoryId: 'cat1', documentKind: 'CONTRATO', legalEntityId: 'E1', laborRegimeId: null })?.id).toBe('catEmp');
    expect(resolveCircuit(circuits, { categoryId: 'cat1', documentKind: 'CONTRATO', legalEntityId: 'E3', laborRegimeId: null })?.id).toBe('cat');
    expect(resolveCircuit(circuits, { categoryId: 'cat9', documentKind: 'CONTRATO', legalEntityId: 'E1', laborRegimeId: null })?.id).toBe('kind');
    expect(resolveCircuit(circuits, { categoryId: 'cat9', documentKind: 'OTRO', legalEntityId: 'E1', laborRegimeId: null })).toBeNull();
  });
});

describe('GPR-FE evidencia encadenada', () => {
  const ev = (seq: number, detail: unknown = { a: 1 }) => ({ requestId: 'r1', seq, eventType: 'X', occurredAt: new Date(Date.UTC(2026, 10, 5, 10, seq)), actor: 'u', source: 'INTERNO', participantId: null, detail });
  const chain = () => {
    let prev = GENESIS_HASH;
    return [1, 2, 3].map((n) => { const e = ev(n); const hash = chainHash(prev, e); const out = { ...e, prevHash: prev, hash, id: `e${n}` }; prev = hash; return out; });
  };

  it('JSON canónico independiente del orden de las claves', () => {
    expect(canonical({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } })).toBe(canonical({ a: { c: [1, { e: 2, f: 1 }], d: 2 }, b: 1 }));
  });

  it('verifica la cadena íntegra y detecta alteración, eliminación y reordenamiento', () => {
    const ok = chain();
    expect(verifyChain(ok).ok).toBe(true);
    expect(verifyChain([ok[0], { ...ok[1], detail: { a: 2 } }, ok[2]]).ok).toBe(false);
    expect(verifyChain([ok[0], ok[2]]).ok).toBe(false);
    expect(verifyChain([ok[0], { ...ok[1], prevHash: GENESIS_HASH }, ok[2]]).ok).toBe(false);
  });
});

describe('GPR-FE proveedores', () => {
  const ctxSim = { providerCode: 'MOCK', signatureMode: 'FES' as const, environment: 'SIMULACION' as const, settings: null, credentials: null };
  const snapshot = { requestNumber: 'FES-2026-000001', documentNumber: 'GDS-2026-000001', documentTitle: 'Contrato', versionNumber: 1, versionSha256: 'a'.repeat(64), signers: [{ fullName: 'Ana', rut: null, role: 'COLABORADOR', status: 'FIRMADO', actedAt: '2026-11-05T10:00:00.000Z' }] };

  it('el MOCK opera solo en simulación y su comprobante lleva la marca sin validez', async () => {
    const mock = new MockSignatureProvider();
    const content = Buffer.from('%PDF-1.4 prueba');
    const sha = createHash('sha256').update(content).digest('hex');
    await expect(mock.requestSignature({ ...ctxSim, environment: 'PRODUCCION' }, { requestNumber: 'X', idempotencyKey: 'k', document: { fileName: 'a.pdf', mimeType: 'application/pdf', sha256: sha, content }, signers: [], flow: 'PARALELO', expiresAt: new Date() })).rejects.toThrow(/SIMULACI/);
    await expect(mock.requestSignature(ctxSim, { requestNumber: 'X', idempotencyKey: 'k', document: { fileName: 'a.pdf', mimeType: 'application/pdf', sha256: 'b'.repeat(64), content }, signers: [], flow: 'PARALELO', expiresAt: new Date() })).rejects.toThrow(/SHA-256/);
    expect((await mock.requestSignature(ctxSim, { requestNumber: 'X', idempotencyKey: 'k', document: { fileName: 'a.pdf', mimeType: 'application/pdf', sha256: sha, content }, signers: [], flow: 'PARALELO', expiresAt: new Date() })).externalId).toBe('MOCK-X');
    const signed = await mock.retrieveSignedDocument(ctxSim, 'MOCK-X', snapshot);
    expect(signed.content.toString('latin1')).toContain(SIMULATION_NOTICE);
    expect((await mock.verify(ctxSim, 'MOCK-X', snapshot)).valid).toBe(false);
  });

  it('valida la firma HMAC de los eventos entrantes', () => {
    const mock = new MockSignatureProvider();
    const body = Buffer.from(JSON.stringify({ eventId: 'ev1', externalId: 'MOCK-X', type: 'FIRMADO' }));
    expect(mock.parseWebhook({ secret: 's3cr3t' }, { headers: { 'x-gpr-signature': hmacHex('s3cr3t', body) }, rawBody: body }).externalEventId).toBe('ev1');
    expect(() => mock.parseWebhook({ secret: 's3cr3t' }, { headers: { 'x-gpr-signature': hmacHex('otro', body) }, rawBody: body })).toThrow(/inválida/);
    expect(() => mock.parseWebhook({ secret: null }, { headers: { 'x-gpr-signature': hmacHex('s3cr3t', body) }, rawBody: body })).toThrow(/secreto/);
    expect(() => mock.parseWebhook({ secret: 's3cr3t' }, { headers: {}, rawBody: body })).toThrow();
  });

  it('el proveedor externo es una plantilla desactivada: rechaza todas las operaciones', async () => {
    const ext = new ExternalProviderTemplate('PROVEEDOR_EXTERNO', 'Proveedor externo');
    expect(ext.implemented).toBe(false);
    await expect(ext.requestSignature(ctxSim)).rejects.toThrow(/no habilitada/);
    await expect(ext.getStatus()).rejects.toThrow(/no habilitada/);
    await expect(ext.retrieveSignedDocument()).rejects.toThrow(/no habilitada/);
  });

  it('el registro no expone credenciales: solo las lee del entorno por referencia', () => {
    const reg = new SignatureProviderRegistry();
    process.env.GPR_FE_CRED_PRUEBA_API_KEY = 'k';
    expect(reg.credentials('prueba', ['API_KEY', 'API_SECRET'])).toEqual({ API_KEY: 'k' });
    expect(reg.credentials(null, ['API_KEY'])).toBeNull();
    expect(JSON.stringify(reg.list())).not.toContain('"k"');
    delete process.env.GPR_FE_CRED_PRUEBA_API_KEY;
  });
});
