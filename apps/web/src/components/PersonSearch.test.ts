import { describe, expect, it } from 'vitest';
import { moveIndex } from './PersonSearch';

describe('PersonSearch: navegación con teclado', () => {
  it('flecha abajo avanza y vuelve al inicio', () => { expect(moveIndex(-1, 1, 3)).toBe(0); expect(moveIndex(0, 1, 3)).toBe(1); expect(moveIndex(2, 1, 3)).toBe(0); });
  it('flecha arriba retrocede y salta al final', () => { expect(moveIndex(0, -1, 3)).toBe(2); expect(moveIndex(2, -1, 3)).toBe(1); });
  it('sin resultados no hay opción activa', () => expect(moveIndex(0, 1, 0)).toBe(-1));
});
