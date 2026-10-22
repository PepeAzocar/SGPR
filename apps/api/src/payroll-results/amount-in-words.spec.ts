import { describe, expect, it } from 'vitest';
import { numberToWords, pesosInWords } from './amount-in-words.js';

describe('monto en palabras (recibo de liquidación)', () => {
  it('líquido del recibo de referencia', () => {
    expect(pesosInWords(4417790)).toBe('Cuatro millones cuatrocientos diecisiete mil setecientos noventa pesos');
  });
  it('casos especiales del español', () => {
    expect(pesosInWords(0)).toBe('Cero pesos');
    expect(pesosInWords(1)).toBe('Un peso');
    expect(pesosInWords(21)).toBe('Veintiún pesos');
    expect(pesosInWords(100)).toBe('Cien pesos');
    expect(pesosInWords(101)).toBe('Ciento un pesos');
    expect(pesosInWords(1000)).toBe('Mil pesos');
    expect(pesosInWords(21000)).toBe('Veintiún mil pesos');
    expect(pesosInWords(31531)).toBe('Treinta y un mil quinientos treinta y un pesos');
    expect(pesosInWords(100000)).toBe('Cien mil pesos');
    expect(pesosInWords(1000000)).toBe('Un millón de pesos');
    expect(pesosInWords(2000000)).toBe('Dos millones de pesos');
    expect(pesosInWords(1001000)).toBe('Un millón mil pesos');
    expect(pesosInWords(777216)).toBe('Setecientos setenta y siete mil doscientos dieciséis pesos');
    expect(pesosInWords(21500000)).toBe('Veintiún millones quinientos mil pesos');
    expect(numberToWords(-5000)).toBe('menos cinco mil');
  });
});
