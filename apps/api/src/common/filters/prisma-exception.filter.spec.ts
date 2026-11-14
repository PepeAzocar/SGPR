import { describe, expect, it } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import { translateDbError } from './prisma-exception.filter.js';

const err = (code: string, meta: Record<string, unknown>, message = 'x') =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test', meta });

describe('traducción de errores de base de datos a conflictos funcionales', () => {
  it('trigger de negocio (RAISE EXCEPTION) → 409 con su mensaje, sin el prefijo técnico', () => {
    const t = translateDbError(err('P2010', { code: 'P0001', message: 'ORG_GUARD: El historial de unidades organizacionales no se modifica ni elimina' }));
    expect(t?.status).toBe(409);
    expect(t?.message).toMatch(/^El historial de unidades organizacionales no se modifica ni elimina\. No se aplicó ningún cambio\.$/);
  });
  it('llave foránea en consulta directa → 409 con la tabla que depende', () => {
    const t = translateDbError(err('P2010', { code: '23503', message: 'update or delete on table "Department" violates foreign key constraint "x" on table "Position" ... referenced from table "Position".' }));
    expect(t).toMatchObject({ status: 409, codigo: 'REFERENCIA' });
    expect(t?.message).toContain('posiciones');
  });
  it('unicidad, referencia, inexistente y concurrencia del cliente', () => {
    expect(translateDbError(err('P2002', { target: ['code'] }))).toMatchObject({ status: 409, codigo: 'DUPLICADO' });
    expect(translateDbError(err('P2003', { field_name: 'Position_departmentId_fkey' }))).toMatchObject({ status: 409, codigo: 'REFERENCIA' });
    expect(translateDbError(err('P2025', {}))).toMatchObject({ status: 404 });
    expect(translateDbError(err('P2034', {}))).toMatchObject({ status: 409, codigo: 'CONCURRENCIA' });
  });
  it('errores no funcionales se dejan al tratamiento estándar (500)', () => {
    expect(translateDbError(err('P2010', { code: '42P01', message: 'relation does not exist' }))).toBeNull();
    expect(translateDbError(err('P1001', {}))).toBeNull();
    expect(translateDbError(new Error('otro'))).toBeNull();
  });
});
