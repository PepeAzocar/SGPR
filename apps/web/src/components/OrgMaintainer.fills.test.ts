import { describe, expect, it } from 'vitest';
import { fillIds, mergeIds } from './OrgMaintainer';
import { MASTER } from './MasterData';

// DOC-19070: el perfil de competencias propone sus competencias al crear o modificar un cargo.
describe('Cargo: el perfil agrega sus competencias', () => {
  const perfil = { id: 'p1', code: 'DEMO-PDIRES', attributes: { competencias: [{ codigo: 'DEMO-LIDPED', id: 'c1', tipo: 'Específica' }, { codigo: 'DEMO-PROBID', id: 'c2', tipo: 'Transversal' }] } };
  it('lee los ids desde attributes', () => expect(fillIds(perfil, 'competencias')).toEqual(['c1', 'c2']));
  it('sin attributes no aporta nada', () => { expect(fillIds({ id: 'x' }, 'competencias')).toEqual([]); expect(fillIds(undefined, 'competencias')).toEqual([]); });
  it('ignora elementos sin id', () => expect(fillIds({ attributes: { competencias: [{ codigo: 'A' }, { id: 'c9' }] } }, 'competencias')).toEqual(['c9']));
  it('suma sin duplicar ni quitar lo marcado', () => { expect(mergeIds('c2,c7', ['c1', 'c2'])).toBe('c2,c7,c1'); expect(mergeIds('', ['c1'])).toBe('c1'); });
  it('el campo Perfil de competencias del cargo alimenta «Competencias (catálogo)»', () => {
    const f = MASTER.cargo.fields.find((x) => x.key === 'competencyProfileId');
    expect(f?.fills).toMatchObject({ target: 'competencyIds', attribute: 'competencias' });
    expect(MASTER.cargo.fields.some((x) => x.key === 'competencyIds' && x.type === 'multiselect')).toBe(true);
  });
});
