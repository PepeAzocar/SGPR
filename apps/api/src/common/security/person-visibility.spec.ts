import { describe, expect, it } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { assertPersonVisible } from './person-visibility.js';

// ACC-FIX: mismo criterio de visibilidad que el contexto de la Ficha, para los destinos de los accesos.
type Rows = Array<{ legalEntityId: string }>;
const fake = (exists: boolean, labor: Rows, hon: Rows, scope: string[] | null) => ({
  prisma: {
    employee: { count: async () => (exists ? 1 : 0) },
    contract: { findMany: async () => labor },
    honContract: { findMany: async () => hon },
  } as never,
  scope: { current: async () => scope } as never,
});
const run = (f: ReturnType<typeof fake>) => assertPersonVisible(f.prisma, f.scope, 'E1');

describe('ACC-FIX assertPersonVisible', () => {
  it('persona inexistente → 404 (recurso), antes de evaluar el alcance', async () => {
    await expect(run(fake(false, [], [], ['LE1']))).rejects.toBeInstanceOf(NotFoundException);
  });
  it('sin restricción de empresas → visible', async () => {
    await expect(run(fake(true, [{ legalEntityId: 'LE2' }], [], null))).resolves.toBeUndefined();
  });
  it('contrato en una empresa del alcance → visible', async () => {
    await expect(run(fake(true, [{ legalEntityId: 'LE2' }, { legalEntityId: 'LE1' }], [], ['LE1']))).resolves.toBeUndefined();
  });
  it('solo honorarios en una empresa del alcance → visible', async () => {
    await expect(run(fake(true, [], [{ legalEntityId: 'LE1' }], ['LE1']))).resolves.toBeUndefined();
  });
  it('persona aún sin relaciones → visible (igual que la ficha)', async () => {
    await expect(run(fake(true, [], [], ['LE1']))).resolves.toBeUndefined();
  });
  it('relaciones solo en otras empresas → 403 (no 404)', async () => {
    await expect(run(fake(true, [{ legalEntityId: 'LE2' }], [{ legalEntityId: 'LE3' }], ['LE1']))).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('alcance vacío con relaciones → 403', async () => {
    await expect(run(fake(true, [{ legalEntityId: 'LE1' }], [], []))).rejects.toBeInstanceOf(ForbiddenException);
  });
});
