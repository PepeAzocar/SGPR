import { describe, expect, it } from 'vitest';
import { createElement as h, Fragment } from 'react';
import { matches, normalizeText, optionsOf } from './SearchSelect';

describe('SearchSelect: búsqueda local', () => {
  it('ignora mayúsculas y tildes', () => expect(normalizeText('ÑÚÑEZ José')).toBe('nunez jose'));
  it('todas las palabras deben aparecer, en cualquier orden', () => { expect(matches('María González Pérez', 'perez maria')).toBe(true); expect(matches('María González Pérez', 'soto')).toBe(false); });
  it('RUT con o sin puntos y guion', () => { expect(matches('12.345.678-5 · María', '123456785')).toBe(true); expect(matches('12.345.678-5 · María', '12.345')).toBe(true); });
  it('lee las opciones como un <select>, incluso dentro de arreglos', () => {
    const opts = optionsOf(h(Fragment, null, h('option', { value: '' }, 'Todos'), [{ id: 'a', n: 'Ana' }, { id: 'b', n: 'Bea' }].map((x) => h('option', { key: x.id, value: x.id }, x.n, ' · ', x.id))));
    expect(opts).toEqual([{ value: '', label: 'Todos' }, { value: 'a', label: 'Ana · a' }, { value: 'b', label: 'Bea · b' }]);
  });
});
