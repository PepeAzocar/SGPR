import { buildPdf } from '../common/pdf/simple-pdf.js';
import { identHeader, versionNature } from './document-management.service.js';

describe('GD — identificación documental en PDF y naturaleza de las versiones', () => {
  it('el encabezado identifica número, versión y origen, en cada página', () => {
    const header = identHeader({ number: 'GD-2026-000123', versionNumber: 1, isSimulation: false }, 'CTR-2026-000004');
    expect(header).toContain('Documento GD-2026-000123');
    expect(header).toContain('version 1');
    expect(header).toContain('origen CTR-2026-000004');
    const pdf = buildPdf({ title: 'Contrato', header, lines: Array.from({ length: 120 }, (_, i) => `Clausula ${i}`) }).toString('latin1');
    expect(pdf.match(/Documento GD-2026-000123 · version 1/g)?.length ?? pdf.split('Documento GD-2026-000123').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('una simulación queda rotulada en la identificación', () => {
    expect(identHeader({ number: 'GDS-2026-000001', versionNumber: 1, isSimulation: true })).toMatch(/^SIMULACION · Documento GDS-2026-000001/);
  });

  it('sin encabezado el PDF es idéntico al anterior (los documentos ya emitidos no cambian)', () => {
    const a = buildPdf({ title: 'X', lines: ['uno'], footer: 'f' });
    const b = buildPdf({ title: 'X', lines: ['uno'], footer: 'f', header: undefined });
    expect(a.equals(b)).toBe(true);
  });

  it('un comprobante de firma simulada no es una versión documental', () => {
    expect(versionNature({ origin: 'SIMULACION', signedRequests: [{ number: 'FES-2026-000001', isSimulation: true }] })).toMatchObject({ isDocumentVersion: false, nature: 'COMPROBANTE_FIRMA_SIMULADA' });
    // La v1 de una copia de simulación también tiene origen SIMULACION, pero ES la copia del documento.
    expect(versionNature({ origin: 'SIMULACION', signedRequests: [] })).toMatchObject({ isDocumentVersion: true, nature: 'DOCUMENTO' });
    expect(versionNature({ origin: 'FIRMADO_PROVEEDOR', signedRequests: [{ number: 'FEA-1', isSimulation: false }] })).toMatchObject({ isDocumentVersion: true, nature: 'DOCUMENTO_FIRMADO' });
    for (const o of ['SINCRONIZADO', 'CARGA', 'GENERADO']) expect(versionNature({ origin: o }).isDocumentVersion).toBe(true);
  });
});
