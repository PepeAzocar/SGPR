import { describe, expect, it } from 'vitest';
import { distinctPersons } from './hon-readiness.js';

describe('personas distintas por función', () => {
  it('acepta cuando cada función puede recaer en alguien distinto', () => { expect(distinctPersons([['a', 'b'], ['a'], ['b', 'c']])).toBe(true); });
  it('rechaza si una persona tendría que cubrir dos funciones', () => { expect(distinctPersons([['a'], ['a'], ['b']])).toBe(false); });
  it('rechaza una función sin titular', () => { expect(distinctPersons([['a'], []])).toBe(false); });
});
