import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { PortalAssistService } from './services/portal-assist.service.js';
import { PortalAssistController } from './portal-assist.controller.js';
import { auditActor } from './security/portal-session.guard.js';

const user = (o: Partial<{ userId: string; role: string; employeeId: string | null }> = {}) => ({ userId: 'op', email: 'op@x', role: 'EMPLOYEE', employeeId: null, accessRoles: [], permissions: ['portal.assist'], ...o }) as never;

function svc(opts: { scope?: string[]; contracts?: string[]; start?: Record<string, unknown> | null; ended?: number }) {
  const records: unknown[] = [];
  const prisma = {
    userLegalEntityScope: { findMany: vi.fn().mockResolvedValue((opts.scope ?? []).map((legalEntityId) => ({ legalEntityId }))) },
    contract: { findMany: vi.fn().mockResolvedValue((opts.contracts ?? ['le1']).map((legalEntityId) => ({ legalEntityId }))) },
    employee: { findUniqueOrThrow: vi.fn().mockResolvedValue({ rut: '1-9', firstName: 'Ana', lastName: 'Pérez', secondLastName: null }) },
    user: { findFirst: vi.fn().mockResolvedValue({ id: 'uA', email: 'a@x' }) },
    portalAudit: { findFirst: vi.fn().mockResolvedValue(opts.start ?? null), count: vi.fn().mockResolvedValue(opts.ended ?? 0) },
  };
  const audit = { record: vi.fn(async (e: unknown) => { records.push(e); }) };
  return { s: new PortalAssistService(prisma as never, audit as never), prisma, records };
}
const ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const startEv = (o: Record<string, unknown> = {}) => ({ actorUserId: 'op', employeeId: 'empA', detail: { motivo: 'Consulta de saldo', expiraEn: new Date(Date.now() + 60_000).toISOString(), colaborador: 'Ana Pérez' }, ...o });

describe('Portal Local — modo asistencia', () => {
  it('exige motivo de 10 a 300 caracteres', async () => {
    const { s } = svc({});
    await expect(s.start(user(), 'empA', 'corto', { ip: null, userAgent: null })).rejects.toThrow(/motivo/);
  });

  it('registra el inicio con operador, colaborador, motivo y vencimiento en la bitácora', async () => {
    const { s, records } = svc({});
    const r = await s.start(user(), 'empA', 'Consulta por saldo de vacaciones', { ip: '1.2.3.4', userAgent: 'ua' });
    expect(r.readOnly).toBe(true);
    expect(records[0]).toMatchObject({ channel: 'ADMIN', actorUserId: 'op', employeeId: 'empA', eventType: 'ASISTENCIA_INICIO', entity: 'asistencia', detail: { motivo: 'Consulta por saldo de vacaciones', colaborador: 'Ana Pérez' } });
  });

  it('rechaza colaboradores con contratos fuera del alcance por empresa del operador', async () => {
    const { s } = svc({ scope: ['le1'], contracts: ['le1', 'le2'] });
    await expect(s.start(user(), 'empA', 'Consulta por saldo de vacaciones', { ip: null, userAgent: null })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('permite al administrador sin restricción de empresas', async () => {
    const { s } = svc({ scope: ['le1'], contracts: ['le1', 'le2'] });
    await expect(s.start(user({ role: 'ADMIN' }), 'empA', 'Consulta por saldo de vacaciones', { ip: null, userAgent: null })).resolves.toBeTruthy();
  });

  it('impide asistirse a sí mismo', async () => {
    const { s } = svc({});
    await expect(s.start(user({ employeeId: 'empA' }), 'empA', 'Consulta por saldo de vacaciones', { ip: null, userAgent: null })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('solo el operador que abrió la sesión puede usarla', async () => {
    const { s } = svc({ start: startEv({ actorUserId: 'otro' }) });
    await expect(s.resolve(user(), ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rechaza sesiones expiradas o cerradas', async () => {
    await expect(svc({ start: startEv({ detail: { motivo: 'x', expiraEn: new Date(Date.now() - 1000).toISOString(), colaborador: 'A' } }) }).s.resolve(user(), ID)).rejects.toThrow(/expiró/);
    await expect(svc({ start: startEv(), ended: 1 }).s.resolve(user(), ID)).rejects.toThrow(/cerrada/);
  });

  it('revalida el alcance al usar la sesión', async () => {
    const { s } = svc({ start: startEv(), scope: ['le9'], contracts: ['le1'] });
    await expect(s.resolve(user(), ID)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('entrega el contexto del colaborador con el operador como actor de auditoría', async () => {
    const p = await svc({ start: startEv() }).s.resolve(user(), ID);
    expect(p.employeeId).toBe('empA');
    expect(auditActor(p)).toMatchObject({ channel: 'ADMIN', actorUserId: 'op', actorEmail: 'op@x', assistDetail: { modo: 'ASISTENCIA', asistenciaId: ID } });
  });

  it('el controlador de asistencia no expone escrituras sobre datos del colaborador', () => {
    const proto = PortalAssistController.prototype as unknown as Record<string, unknown>;
    const writes = Object.getOwnPropertyNames(proto)
      .filter((k) => typeof proto[k] === 'function' && Reflect.getMetadata(METHOD_METADATA, proto[k] as object) !== undefined)
      .filter((k) => Reflect.getMetadata(METHOD_METADATA, proto[k] as object) !== RequestMethod.GET)
      .map((k) => Reflect.getMetadata(PATH_METADATA, proto[k] as object));
    expect(writes.sort()).toEqual(['sessions', 'sessions/:aid/end']);
  });
});
