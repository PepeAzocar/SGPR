import { describe, expect, it } from 'vitest';
import { parseScaleMatrix, scaleContentHash } from './aps-rules.js';

// Escala de Sueldos Enero 2026 Salud — Municipalidad de Puchuncaví (fuente pública; transcripción verificada 90/90 con el PDF).
const ENERO = `NIVEL;A;B;C;D;E;F
15;865936;691158;383553;355190;333019;309825
14;964272;768698;422121;387802;364020;336862
13;1062620;846238;460705;420410;395007;363896
12;1180618;939272;499264;453026;426010;390932
11;1278961;1016808;537846;495487;456997;417970
10;1375443;1094337;576408;518254;487993;445005
9;1475633;1171872;614987;550861;518992;472037
8;1488493;1249411;653557;583478;549981;499067
7;1642106;1326932;694472;618067;582852;527741
6;1738630;1404457;733045;650686;613849;554774
5;1835139;1481999;771610;681657;644843;581811
4;1931667;1559533;810189;715912;675830;608848
3;2028190;1607518;848755;736105;706832;635877
2;2124707;1683619;887339;781142;737825;662917
1;2197806;1744492;923564;811780;766933;688301`;

describe('APS-03 — importación de la matriz de sueldos base', () => {
  it('acepta exactamente 90 valores enteros sin modificarlos', () => {
    const r = parseScaleMatrix(ENERO);
    expect(r.errors).toEqual([]);
    expect(r.cells).toHaveLength(90);
    expect(r.cells.find((c) => c.category === 'A' && c.level === 1)?.amount).toBe(2197806);
    expect(r.cells.find((c) => c.category === 'F' && c.level === 15)?.amount).toBe(309825);
    expect(r.checks.filter((c) => c.blocking && !c.ok)).toEqual([]);
  });
  it('registra la anomalía de origen (A, paso 9→8) como observación, sin corregirla', () => {
    const r = parseScaleMatrix(ENERO);
    expect(r.observations).toHaveLength(1);
    expect(r.observations[0]).toContain('Categoría A: el paso del nivel 9 al 8');
    expect(r.cells.find((c) => c.category === 'A' && c.level === 8)?.amount).toBe(1488493);
  });
  it('la huella no depende del orden de las filas y cambia con un solo peso', () => {
    const lines = ENERO.split('\n');
    const reordered = [lines[0], ...lines.slice(1).reverse()].join('\n');
    expect(scaleContentHash(parseScaleMatrix(reordered).cells)).toBe(scaleContentHash(parseScaleMatrix(ENERO).cells));
    expect(scaleContentHash(parseScaleMatrix(ENERO.replace('688301', '688302')).cells)).not.toBe(scaleContentHash(parseScaleMatrix(ENERO).cells));
  });
  it('rechaza estructura inválida: encabezado, nivel duplicado, faltantes, nulos, negativos, separadores y decimales', () => {
    expect(parseScaleMatrix(ENERO.replace('NIVEL;A;B;C;D;E;F', 'NIVEL;A;B;C;D;E')).errors.join()).toContain('Encabezado');
    expect(parseScaleMatrix(ENERO.replace('14;964272', '15;964272')).errors.join()).toContain('duplicado');
    expect(parseScaleMatrix(ENERO.split('\n').slice(0, 15).join('\n')).errors.join()).toContain('faltantes');
    expect(parseScaleMatrix(ENERO.replace('865936', '')).errors.join()).toContain('valor nulo');
    expect(parseScaleMatrix(ENERO.replace('865936', '-865936')).errors.join()).toContain('negativo');
    expect(parseScaleMatrix(ENERO.replace('865936', '865.936')).errors.join()).toContain('no es un entero');
    expect(parseScaleMatrix(ENERO.replace('865936', '865936,5')).errors.join()).toContain('no es un entero');
    expect(parseScaleMatrix(ENERO.replace('15;865936', '15;865936;1')).errors.join()).toContain('7 columnas');
    expect(parseScaleMatrix(ENERO.replace('15;865936', '16;865936')).errors.join()).toContain('fuera de 1–15');
    expect(parseScaleMatrix(ENERO.replace('865936', '0')).errors.join()).toContain('cero');
    expect(parseScaleMatrix(ENERO.replace('865936', '-1')).cells).toEqual([]);
  });
  it('una progresión no ascendente se informa (no bloquea ni se corrige)', () => {
    const r = parseScaleMatrix(ENERO.replace('1;2197806', '1;2000000'));
    expect(r.errors).toEqual([]);
    expect(r.observations.join()).toContain('no supera');
    expect(r.checks.find((c) => c.code === 'IMP-05')?.ok).toBe(false);
  });
});
