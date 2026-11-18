import { describe, expect, it } from 'vitest';
import { classifyHiring, DEFAULT_BLOCKED_MESSAGE } from './regime-classification.js';

const CT = { id: 'r-ct', code: 'CODIGO_TRABAJO', name: 'Código del Trabajo', isActive: true, engineRegime: 'CODIGO_TRABAJO' };
const ED = { id: 'r-ed', code: 'LEY_19070', name: 'Estatuto Docente', isActive: true, engineRegime: 'ESTATUTO_DOCENTE' };
const AE = { id: 'r-ae', code: 'LEY_19464', name: 'Asistentes', isActive: true, engineRegime: 'ASISTENTES_EDUCACION' };
const HON = { id: 'r-hon', code: 'HONORARIOS', name: 'Honorarios', isActive: true, engineRegime: 'HONORARIOS' };
const op = { code: 'CT', hiringStatus: 'OPERATIVO', blockedMessage: null };
const prep = (msg: string | null = null) => ({ code: 'ED', hiringStatus: 'PREPARADO', blockedMessage: msg });

describe('MREG-01 classifyHiring', () => {
  it('Código del Trabajo operativo: se formaliza sin restricciones nuevas', () => {
    expect(classifyHiring({ regime: CT, profile: op, employerRegimeIds: null })).toEqual({ formalizable: true, preparatory: false, blockers: [], blockedMessage: null });
  });

  it('régimen preparado: estructura visible, formalización bloqueada con el mensaje configurado', () => {
    const r = classifyHiring({ regime: ED, profile: prep('Mensaje X'), employerRegimeIds: null });
    expect(r.formalizable).toBe(false);
    expect(r.preparatory).toBe(true);
    expect(r.blockers).toEqual([]);
    expect(r.blockedMessage).toBe('Mensaje X');
    expect(classifyHiring({ regime: AE, profile: prep(), employerRegimeIds: null }).blockedMessage).toBe(DEFAULT_BLOCKED_MESSAGE);
  });

  it('régimen sin perfil o inactivo en el módulo: no se ofrece ni se formaliza', () => {
    expect(classifyHiring({ regime: CT, profile: null, employerRegimeIds: null }).formalizable).toBe(false);
    expect(classifyHiring({ regime: CT, profile: { ...op, hiringStatus: 'INACTIVO' }, employerRegimeIds: null }).blockers[0]).toMatch(/no está habilitado/);
    expect(classifyHiring({ regime: { ...CT, isActive: false }, profile: op, employerRegimeIds: null }).blockers[0]).toMatch(/no está activo/);
    expect(classifyHiring({ regime: null, profile: null, employerRegimeIds: null }).blockers).toEqual(['Régimen laboral inexistente']);
  });

  it('Honorarios se administra en su módulo, nunca como contrato laboral', () => {
    const r = classifyHiring({ regime: HON, profile: op, employerRegimeIds: null });
    expect(r.formalizable).toBe(false);
    expect(r.blockers[0]).toMatch(/módulo Honorarios/);
  });

  it('compatibilidad empleador–régimen: sin configuración no restringe; con configuración solo los habilitados', () => {
    expect(classifyHiring({ regime: CT, profile: op, employerRegimeIds: ['r-ct'] }).formalizable).toBe(true);
    const r = classifyHiring({ regime: CT, profile: op, employerRegimeIds: ['r-ed'], employerName: 'Empresa 1' });
    expect(r.formalizable).toBe(false);
    expect(r.blockers).toEqual(['El empleador Empresa 1 no tiene habilitado el régimen Código del Trabajo']);
  });

  it('categoría y modalidad de otro régimen se rechazan (no hay lista única de categorías)', () => {
    const r = classifyHiring({ regime: CT, profile: op, employerRegimeIds: null,
      staffCategory: { laborRegimeId: 'r-ed', isActive: true, code: 'DOCENTE' }, contractType: { laborRegimeId: 'r-ed', isActive: true, code: 'TITULAR' } });
    expect(r.formalizable).toBe(false);
    expect(r.blockers).toEqual(['La categoría o estamento DOCENTE no pertenece al régimen Código del Trabajo', 'La modalidad TITULAR no pertenece al régimen Código del Trabajo']);
  });

  it('un régimen preparado sigue bloqueado aunque el empleador lo tenga habilitado', () => {
    const r = classifyHiring({ regime: ED, profile: prep(), employerRegimeIds: ['r-ed'] });
    expect(r).toMatchObject({ formalizable: false, preparatory: true, blockers: [] });
    expect(classifyHiring({ regime: ED, profile: prep(), employerRegimeIds: ['r-ct'] }).blockers).toEqual(['El empleador no tiene habilitado el régimen Estatuto Docente']);
  });
});
