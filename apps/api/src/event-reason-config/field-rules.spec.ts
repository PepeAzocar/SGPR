import { documentVariableFor, validateFieldConfigs, validateSubmittedValues, type FieldConfig } from './field-rules.js';

const base: FieldConfig = {
  code: 'NEW_WEEKLY_HOURS',
  label: 'Nuevas horas semanales',
  dataType: 'INTEGER',
  sortOrder: 1,
  visible: true,
  required: true,
  editable: true,
  showPrevious: true,
  captureNew: true,
  impactsContract: true,
  imputationTarget: 'CONTRACT_WEEKLY_HOURS',
};

describe('motor de Motivos de Eventos — reglas de campos', () => {
  it('acepta una configuración coherente y deriva la variable documental del código', () => {
    expect(validateFieldConfigs([base])).toEqual([]);
    expect(documentVariableFor('NEW_WORK_SCHEDULE')).toBe('new_work_schedule');
  });

  it('rechaza configuraciones inconsistentes', () => {
    const errors = validateFieldConfigs([
      { ...base, code: 'mal codigo' },
      { ...base, code: 'CC', dataType: 'ENTITY_REFERENCE', dataSource: 'URL_ARBITRARIA', imputationTarget: null, impactsContract: false, showPrevious: false },
      { ...base, code: 'X1', imputationTarget: 'CONTRACT_BASE_SALARY' },
      { ...base, code: 'X2', required: true, editable: false },
      { ...base, code: 'X3', showPrevious: true, impactsContract: false, imputationTarget: null },
    ]);
    expect(errors.some((e) => e.includes('MAYÚSCULAS'))).toBe(true);
    expect(errors.some((e) => e.includes('fuente de datos controlada'))).toBe(true);
    expect(errors.some((e) => e.includes('requiere tipo MONEY'))).toBe(true);
    expect(errors.some((e) => e.includes('obligatorio debe ser visible, editable'))).toBe(true);
    expect(errors.some((e) => e.includes('"mostrar anterior" requiere'))).toBe(true);
  });

  it('valida obligatoriedad, tipos, solo lectura y campos desconocidos', () => {
    const fields: FieldConfig[] = [
      base,
      { ...base, code: 'OBS', label: 'Observación', dataType: 'TEXT', required: false, showPrevious: false, impactsContract: false, imputationTarget: null },
      { ...base, code: 'RO', label: 'Solo lectura', editable: false, required: false },
    ];
    expect(validateSubmittedValues(fields, {}).errors).toContain('Nuevas horas semanales: es obligatorio');
    expect(validateSubmittedValues(fields, { NEW_WEEKLY_HOURS: '40,5' }).errors[0]).toContain('entero');
    expect(validateSubmittedValues(fields, { NEW_WEEKLY_HOURS: 40, RO: 3 }).errors[0]).toContain('solo lectura');
    expect(validateSubmittedValues(fields, { NEW_WEEKLY_HOURS: 40, OTRO: 'x' }).errors[0]).toContain('no pertenece');
    const ok = validateSubmittedValues(fields, { NEW_WEEKLY_HOURS: '40', OBS: '  hola ' });
    expect(ok.errors).toEqual([]);
    expect(ok.values.get('NEW_WEEKLY_HOURS')).toEqual({ value: '40', referenceId: null });
    expect(ok.values.get('OBS')).toEqual({ value: 'hola', referenceId: null });
  });
});
