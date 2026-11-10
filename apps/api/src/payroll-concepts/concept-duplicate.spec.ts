import { describe, expect, it } from 'vitest';
import { duplicateErrors, normalizeName, sourceVersion, type DuplicateSource } from './concept-duplicate.js';

const model: DuplicateSource = { code: 'MOD_F04_BONO_UNIDAD_PRODUCIDA', name: 'Modelo F04', isSystem: false, legal: false, isLibraryModel: true, formulas: [{ version: 1, status: 'DRAFT', adjustment: { mode: 'FIXED', amount: 1500 } }] };
const existing = { codes: new Set(['MOD_F04_BONO_UNIDAD_PRODUCIDA', 'SUELDO_BASE', 'BONO_CAJAS']), names: new Set([normalizeName('Modelo F04'), normalizeName('Bono por cajas armadas')]) };
const system = new Set(['SUELDO_BASE', 'GRATIFICACION']);
const ok = { code: 'BONO_PIEZAS', name: 'Bono por piezas terminadas', effectiveFrom: '2026-12-01' };

describe('CT-HAB-01 · Duplicar concepto: reglas', () => {
  it('una copia válida no tiene errores', () => {
    expect(duplicateErrors(model, ok, existing, system)).toEqual([]);
    expect(duplicateErrors(model, { ...ok, code: ' bono_piezas ' }, existing, system)).toEqual([]); // se normaliza a mayúsculas
  });
  it('exige un código nuevo, válido y no reservado', () => {
    expect(duplicateErrors(model, { ...ok, code: 'BONO_CAJAS' }, existing, system).join()).toMatch(/Ya existe un concepto con el código BONO_CAJAS/);
    expect(duplicateErrors(model, { ...ok, code: 'MOD_F04_COPIA' }, existing, system).join()).toMatch(/reservado/);
    expect(duplicateErrors(model, { ...ok, code: 'GRATIFICACION' }, existing, system).join()).toMatch(/legal del sistema/);
    for (const bad of ['', 'ab', '1BONO', 'BONO-PIEZAS', 'BONO PIEZAS', 'X'.repeat(41)]) expect(duplicateErrors(model, { ...ok, code: bad }, existing, system).join(), bad).toMatch(/Código nuevo inválido/);
  });
  it('rechaza nombres repetidos sin distinguir mayúsculas, tildes ni espacios', () => {
    expect(duplicateErrors(model, { ...ok, name: 'BONO  por  cajas ármadas' }, existing, system).join()).toMatch(/Ya existe un concepto llamado/);
    expect(duplicateErrors(model, { ...ok, name: 'ab' }, existing, system).join()).toMatch(/3 a 150/);
  });
  it('valida la vigencia', () => {
    expect(duplicateErrors(model, { ...ok, effectiveFrom: '01-12-2026' }, existing, system).join()).toMatch(/vigencia desde/);
    expect(duplicateErrors(model, { ...ok, effectiveTo: '2026-11-30' }, existing, system).join()).toMatch(/no puede ser anterior/);
    expect(duplicateErrors(model, { ...ok, effectiveTo: '2027-11-30' }, existing, system)).toEqual([]);
  });
  it('no duplica conceptos legales ni versiones rechazadas o inexistentes', () => {
    expect(duplicateErrors({ ...model, code: 'GRATIFICACION', legal: true }, ok, existing, system).join()).toMatch(/concepto legal/);
    expect(duplicateErrors({ ...model, formulas: [{ version: 1, status: 'REJECTED', adjustment: null }] }, ok, existing, system).join()).toMatch(/no tiene una versión/);
    expect(duplicateErrors(model, { ...ok, formulaVersion: 7 }, existing, system).join()).toMatch(/no tiene la versión 7/);
  });
  it('el nuevo monto base solo aplica si el origen usa MONTO_BASE y debe ser positivo', () => {
    expect(duplicateErrors(model, { ...ok, adjustmentAmount: 2000 }, existing, system)).toEqual([]);
    expect(duplicateErrors(model, { ...ok, adjustmentAmount: 0 }, existing, system).join()).toMatch(/mayor que 0/);
    expect(duplicateErrors({ ...model, formulas: [{ version: 1, status: 'DRAFT', adjustment: null }] }, { ...ok, adjustmentAmount: 5 }, existing, system).join()).toMatch(/no usa monto base/);
  });
  it('elige la versión más reciente no rechazada', () => {
    const src = { ...model, formulas: [{ version: 1, status: 'ACTIVE', adjustment: null }, { version: 3, status: 'REJECTED', adjustment: null }, { version: 2, status: 'DRAFT', adjustment: null }] };
    expect(sourceVersion(src)?.version).toBe(2);
    expect(sourceVersion(src, 1)?.version).toBe(1);
  });
});
