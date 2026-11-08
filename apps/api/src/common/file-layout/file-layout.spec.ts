import { describe, expect, it } from 'vitest';
import { formatDate, renderFile, specErrors, type LayoutSpec } from './file-layout.js';

const base: LayoutSpec = {
  kind: 'DELIMITED', encoding: 'latin1', separator: ';', lineEnding: 'CRLF', dateFormat: 'ddMMyyyy', fileNamePattern: 'PAGO_{lote}_{fecha:yyyyMMdd}', extension: 'txt',
  header: [{ name: 'tipo', constant: 'H', type: 'TEXT' }, { name: 'fecha', source: 'ctx.fecha', type: 'DATE' }, { name: 'n', source: 'count', type: 'NUMBER' }],
  detail: [{ name: 'rut', source: 'row.rut', type: 'TEXT', rutPart: 'NODASH', required: true }, { name: 'banco', source: 'row.banco', type: 'TEXT', equivalence: 'bank', required: true }, { name: 'monto', source: 'row.monto', type: 'NUMBER' }],
  footer: [{ name: 'total', source: 'sum:monto', type: 'NUMBER' }],
  equivalences: { bank: { B1: '012' } },
};
const ctx = { fecha: '2026-11-30', lote: 7 };

describe('archivos parametrizables', () => {
  it('genera cabecera, detalle, totales y nombre según la especificación', () => {
    const r = renderFile(base, ctx, [{ rut: '11.111.111-1', banco: 'B1', monto: '1000.00' }, { rut: '22222222-2', banco: 'B1', monto: '2500' }]);
    expect(r.errors).toEqual([]);
    expect(r.content.toString('latin1')).toBe('H;30112026;2\r\n111111111;012;1000\r\n222222222;012;2500\r\n3500\r\n');
    expect(r.fileName).toBe('PAGO_7_20261130.txt');
  });
  it('ancho fijo rellena y nunca trunca', () => {
    const spec: LayoutSpec = { ...base, kind: 'FIXED', separator: undefined, header: undefined, footer: undefined, detail: [{ name: 'nombre', source: 'row.n', type: 'TEXT', length: 5 }, { name: 'monto', source: 'row.m', type: 'NUMBER', length: 6 }] };
    expect(renderFile(spec, ctx, [{ n: 'ANA', m: 12 }]).content.toString()).toBe('ANA  000012\r\n');
    expect(renderFile(spec, ctx, [{ n: 'ANABELA', m: 12 }]).errors[0]).toMatch(/excede 5/);
  });
  it('no supone códigos: exige equivalencia del banco', () => {
    expect(renderFile(base, ctx, [{ rut: '11111111-1', banco: 'B9', monto: 1 }]).errors[0]).toMatch(/sin equivalencia/);
  });
  it('rechaza valores con el separador, sin obligatorios y caracteres no representables', () => {
    expect(renderFile({ ...base, detail: [{ name: 'x', source: 'row.x', type: 'TEXT' }] }, ctx, [{ x: 'a;b' }]).errors[0]).toMatch(/separador/);
    expect(renderFile({ ...base, detail: [{ name: 'x', source: 'row.x', type: 'TEXT', required: true }] }, ctx, [{}]).errors[0]).toMatch(/obligatorio/);
    expect(renderFile({ ...base, encoding: 'ascii', detail: [{ name: 'x', source: 'row.x', type: 'TEXT' }] }, ctx, [{ x: 'Ñuñoa' }]).errors[0]).toMatch(/no representables/);
  });
  it('codifica Latin-1 cuando el banco lo exige', () => {
    const r = renderFile({ ...base, header: undefined, footer: undefined, detail: [{ name: 'x', source: 'row.x', type: 'TEXT' }] }, ctx, [{ x: 'Ñ' }]);
    expect([...r.content]).toEqual([0xd1, 13, 10]);
  });
  it('valida la especificación', () => {
    expect(specErrors({ ...base, kind: 'FIXED', separator: undefined })).toContain('header.tipo: el ancho fijo exige longitud');
    expect(specErrors({ ...base, fileNamePattern: '../x' })).toContain('Nombre de archivo no válido');
    expect(specErrors(base)).toEqual([]);
    expect(specErrors({ ...base, detail: [{ name: 'x', type: 'TEXT', source: 'row.x', constant: 'y' }] })[0]).toMatch(/origen o valor/);
  });
  it('formatea fechas', () => expect(formatDate('2026-03-09', 'yy/MM/dd')).toBe('26/03/09'));
});
