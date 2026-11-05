import { describe, expect, it } from 'vitest';
import { deliveryChannelAllowed, documentNumber, effectiveStatus, nextDeliveryStatus, payrollTitle, periodKey, resolveCategory, safeFileName } from './rules.js';

const cat = (id: string, kind: string, le: string | null = null, regime: string | null = null, active = true) => ({ id, code: id.toUpperCase(), documentKind: kind, legalEntityId: le, laborRegimeId: regime, active });

describe('GPR-GD reglas', () => {
  it('resuelve la categoría más específica (empresa + régimen > empresa > régimen > general)', () => {
    const cats = [cat('general', 'CONTRATO'), cat('regimen', 'CONTRATO', null, 'CT'), cat('empresa', 'CONTRATO', 'E1'), cat('ambas', 'CONTRATO', 'E1', 'CT'), cat('otra', 'CONTRATO', 'E2', 'CT')];
    expect(resolveCategory(cats, 'CONTRATO', 'E1', 'CT')?.id).toBe('ambas');
    expect(resolveCategory(cats, 'CONTRATO', 'E1', 'EDU')?.id).toBe('empresa');
    expect(resolveCategory(cats, 'CONTRATO', 'E3', 'CT')?.id).toBe('regimen');
    expect(resolveCategory(cats, 'CONTRATO', 'E3', 'EDU')?.id).toBe('general');
  });

  it('no supone categorías: sin una activa para la clase devuelve null; el repositorio admite clases nuevas', () => {
    expect(resolveCategory([cat('a', 'CONTRATO', null, null, false)], 'CONTRATO', 'E1', null)).toBeNull();
    expect(resolveCategory([cat('cert', 'CERTIFICADO_ANTIGUEDAD')], 'CERTIFICADO_ANTIGUEDAD', 'E1', null)?.id).toBe('cert');
  });

  it('deriva VENCIDO desde la vigencia sin alterar el estado guardado', () => {
    expect(effectiveStatus({ status: 'VIGENTE', validTo: new Date('2026-10-31T00:00:00Z') }, '2026-11-05')).toBe('VENCIDO');
    expect(effectiveStatus({ status: 'VIGENTE', validTo: new Date('2026-11-05T00:00:00Z') }, '2026-11-05')).toBe('VIGENTE');
    expect(effectiveStatus({ status: 'ANULADO', validTo: new Date('2020-01-01T00:00:00Z') }, '2026-11-05')).toBe('ANULADO');
  });

  it('distingue liquidación regular y cada corrección', () => {
    expect(periodKey(2026, 3)).toBe('2026-03');
    expect(payrollTitle('REGULAR', '2026-10', null)).toBe('Liquidación de remuneraciones 2026-10');
    expect(payrollTitle('CORRECTION', '2026-10', 2)).toBe('Liquidación de corrección N.º 2 2026-10');
    expect(documentNumber('GD', 2026, 42)).toBe('GD-2026-000042');
  });

  it('entrega electrónica solo con consentimiento vigente; canales alternativos siempre', () => {
    expect(deliveryChannelAllowed('ELECTRONICO', null).ok).toBe(false);
    expect(deliveryChannelAllowed('ELECTRONICO', { status: 'RECHAZADO' }).ok).toBe(false);
    expect(deliveryChannelAllowed('ELECTRONICO', { status: 'OTORGADO' }).ok).toBe(true);
    expect(deliveryChannelAllowed('PRESENCIAL', null).ok).toBe(true);
    expect(deliveryChannelAllowed('FAX', null).ok).toBe(false);
  });

  it('las entregas solo avanzan: emisión → entrega → recepción; no se anula lo recibido', () => {
    expect(nextDeliveryStatus('EMITIDO', 'ENTREGAR')).toBe('ENTREGADO');
    expect(nextDeliveryStatus('ENTREGADO', 'RECIBIR')).toBe('RECIBIDO');
    expect(nextDeliveryStatus('EMITIDO', 'ANULAR')).toBe('ANULADO');
    expect(() => nextDeliveryStatus('RECIBIDO', 'ANULAR')).toThrow();
    expect(() => nextDeliveryStatus('ENTREGADO', 'ENTREGAR')).toThrow();
  });

  it('genera nombres de archivo seguros', () => {
    expect(safeFileName('Liquidación de corrección N.º 2 / 2026-10.pdf')).toBe('Liquidacion_de_correccion_N._2_2026-10.pdf');
    expect(safeFileName('../../etc/passwd')).not.toContain('/');
  });
});
