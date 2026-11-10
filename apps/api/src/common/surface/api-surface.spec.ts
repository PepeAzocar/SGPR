import { describe, expect, it } from 'vitest';
import { apiSurface, canonicalPath, surfaceAllows } from './api-surface.js';

describe('ARQ-PORTAL-02 · E-3 superficie de la API', () => {
  it('lee la superficie del entorno y rechaza valores desconocidos', () => {
    expect(apiSurface({})).toBe('all');
    expect(apiSurface({ GPR_API_SURFACE: ' Portal ' })).toBe('portal');
    expect(apiSurface({ GPR_API_SURFACE: 'admin' })).toBe('admin');
    expect(() => apiSurface({ GPR_API_SURFACE: 'publico' })).toThrow(/inválido/);
  });

  it('servicio público: solo la lista explícita', () => {
    for (const ok of ['/api/portal/auth/login', '/api/portal/payslips/abc/pdf', '/api/portal/privacy/requests', '/api/public/certificates/ABC123', '/api/health', '/api/portal']) expect(surfaceAllows('portal', ok), ok).toBe(true);
    for (const no of ['/api', '/api/', '/', '/api/auth/login', '/api/vacations/requests', '/api/payroll-books/remuneraciones', '/api/portal-assist/s/x/payslips', '/api/public/otra', '/api/healthz', '/api/health/extra', '/api/users', '/api/document-management/x']) expect(surfaceAllows('portal', no), no).toBe(false);
  });

  it('servicio público: variantes que podrían alcanzar rutas administrativas', () => {
    for (const evil of ['/API/VACATIONS/requests', '/api/portal/../vacations/requests', '/api/portal/%2e%2e/vacations', '/api/portal/..%2fvacations', '/api/portal%2f..%2fusers', '//api/portal/x', '/api/portal\\..\\users', '/api/portal/./x', 'api/portal/x', '/api/portal/x%00']) expect(surfaceAllows('portal', evil), evil).toBe(false);
    expect(surfaceAllows('portal', '/API/Portal/Payslips')).toBe(true); // misma ruta pública, otra capitalización
  });

  it('servicio administrativo: no atiende el portal público pero sí el Portal Local (asistencia)', () => {
    for (const no of ['/api/portal/auth/login', '/api/portal/payslips', '/api/public/certificates/X', '/API/PORTAL/payslips']) expect(surfaceAllows('admin', no), no).toBe(false);
    for (const ok of ['/api/vacations/requests', '/api/portal-assist/s/x/payslips', '/api/auth/login', '/api/health', '/api']) expect(surfaceAllows('admin', ok), ok).toBe(true);
  });

  it('modo local (all): sin restricciones, como hasta ahora', () => {
    for (const p of ['/api/portal/payslips', '/api/vacations/requests', '/api/portal-assist/s/x']) expect(surfaceAllows('all', p)).toBe(true);
  });

  it('canonicaliza y descarta rutas ambiguas', () => {
    expect(canonicalPath('/API/Portal/')).toBe('/api/portal');
    expect(canonicalPath('/api/portal/x?y=1')).toBe('/api/portal/x');
    expect(canonicalPath('/api/portal/../x')).toBeNull();
    expect(canonicalPath('/api//portal')).toBeNull();
  });
});
