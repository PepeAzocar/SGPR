import { describe, expect, it } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { IdentityService, sameIdentity } from './identity.service.js';

/** Base mínima en memoria: dos cuentas de la misma persona (RUN 11111111-1) y otra persona. */
const users = [
  { id: 'u-admin', email: 'ana.admin@x.cl', employeeId: null, personRut: '11111111-1' },
  { id: 'u-portal', email: 'ana@x.cl', employeeId: 'e-ana', personRut: '11111111-1' },
  { id: 'u-otro', email: 'pedro@x.cl', employeeId: 'e-pedro', personRut: '22222222-2' },
  { id: 'u-sin', email: 'legacy@x.cl', employeeId: null, personRut: null },
];
const employees = [{ id: 'e-ana', rut: '11111111-1' }, { id: 'e-pedro', rut: '22222222-2' }];
type W = { id?: string; email?: { equals: string }; personRut?: { in: string[] }; employeeId?: { in: string[] } };
const match = (u: (typeof users)[number], w: W) =>
  (w.id && u.id === w.id) || (w.email && u.email.toLowerCase() === w.email.equals.toLowerCase()) ||
  (w.personRut && !!u.personRut && w.personRut.in.includes(u.personRut)) || (w.employeeId && !!u.employeeId && w.employeeId.in.includes(u.employeeId));
const prisma = {
  user: { findMany: async ({ where }: { where: { OR: W[] } }) => users.filter((u) => where.OR.some((w) => match(u, w))) },
  employee: { findMany: async ({ where }: { where: { id?: { in: string[] }; rut?: { in: string[] } } }) => employees.filter((e) => (where.id ? where.id.in.includes(e.id) : true) && (where.rut ? where.rut.in.includes(e.rut) : true)) },
};
const svc = new IdentityService(prisma as never);

describe('SEG-ID identidad por persona', () => {
  it('la cuenta administrativa y la personal de la misma persona son la misma identidad', async () => {
    expect(await svc.same({ userId: 'u-admin' }, { userId: 'u-portal' })).toBe(true);
    expect(await svc.same({ email: 'ANA.ADMIN@x.cl' }, { employeeId: 'e-ana' })).toBe(true);
  });
  it('personas distintas no se confunden', async () => {
    expect(await svc.same({ userId: 'u-admin' }, { userId: 'u-otro' })).toBe(false);
    expect(await svc.same({ userId: 'u-sin' }, { userId: 'u-otro' })).toBe(false);
  });
  it('una cuenta sin RUN solo se identifica consigo misma', async () => {
    expect(await svc.same({ userId: 'u-sin' }, { email: 'legacy@x.cl' })).toBe(true);
    expect(await svc.rutOf('u-sin')).toBeNull();
  });
  it('impide operar sobre los antecedentes propios desde otra cuenta', async () => {
    await expect(svc.assertNotOwnEmployees({ userId: 'u-admin' }, ['e-ana'])).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.assertNotOwnEmployees({ userId: 'u-admin' }, ['e-pedro'])).resolves.toBeUndefined();
  });
  it('sameIdentity compara por RUN aunque no compartan cuenta ni correo', () => {
    const a = { userIds: new Set(['a']), emails: new Set(['a@x']), employeeIds: new Set<string>(), ruts: new Set(['1-9']) };
    const b = { userIds: new Set(['b']), emails: new Set(['b@x']), employeeIds: new Set<string>(), ruts: new Set(['1-9']) };
    expect(sameIdentity(a, b)).toBe(true);
  });
});
