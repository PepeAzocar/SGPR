import { describe, expect, it } from 'vitest';
import { groupFields, REQUIREMENT_LABEL, STATUS_LABEL, type RegimeField } from './HiringClassification';

const f = (groupCode: string, fieldCode: string, requirement: RegimeField['requirement'] = 'POR_DEFINIR'): RegimeField => ({
  id: fieldCode, groupCode, groupLabel: groupCode.toLowerCase(), fieldCode, label: fieldCode, origin: 'ESPECIFICO', requirement, storage: null, optionsSource: null, note: null,
});

describe('MREG-01 — estructura contractual por régimen', () => {
  it('agrupa los campos por grupo funcional conservando el orden configurado', () => {
    const g = groupFields([f('CLASIFICACION', 'EMPLEADOR'), f('JORNADA', 'HORAS_AULA'), f('CLASIFICACION', 'REGIMEN')]);
    expect(g.map((x) => x.code)).toEqual(['CLASIFICACION', 'JORNADA']);
    expect(g[0].fields.map((x) => x.fieldCode)).toEqual(['EMPLEADOR', 'REGIMEN']);
  });

  it('no presenta como operativo un régimen preparado ni un requisito sin definir', () => {
    expect(STATUS_LABEL.PREPARADO).toMatch(/formalización bloqueada/);
    expect(REQUIREMENT_LABEL.POR_DEFINIR).toMatch(/configuración normativa pendiente/);
    expect(STATUS_LABEL.OPERATIVO).toMatch(/operativa/);
  });
});
