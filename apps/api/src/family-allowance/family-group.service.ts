import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { checkRut } from '../common/validators/rut.util.js';
import type { ExtinguishDto, FamilyMemberDto, UpdateFamilyMemberDto } from './dto.js';

const day = (s?: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const dk = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * ASF-01 — Grupo familiar: integrantes con o sin derecho a beneficio. Distingue integrante
 * registrado, carga legalmente reconocida y carga con pago autorizado; historial append-only.
 * No depende del contrato: se conserva aunque el colaborador no tenga relación vigente.
 */
@Injectable()
export class FamilyGroupService {
  constructor(private prisma: PrismaService) {}

  async searchEmployees(q: string) {
    const term = (q ?? '').trim();
    if (term.length < 2) return [];
    const rut = checkRut(term);
    const emps = await this.prisma.employee.findMany({
      where: rut.valid ? { rut: rut.normalized } : { OR: [{ rut: { contains: term.replace(/\./g, ''), mode: 'insensitive' } }, { firstName: { contains: term, mode: 'insensitive' } }, { lastName: { contains: term, mode: 'insensitive' } }, { secondLastName: { contains: term, mode: 'insensitive' } }] },
      select: { id: true, rut: true, firstName: true, lastName: true, secondLastName: true, status: true },
      take: 30, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const counts = await this.prisma.familyMember.groupBy({ by: ['employeeId'], where: { employeeId: { in: emps.map((e) => e.id) } }, _count: { _all: true } });
    const byId = new Map(counts.map((c) => [c.employeeId, c._count._all]));
    return emps.map((e) => ({ ...e, name: [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' '), members: byId.get(e.id) ?? 0 }));
  }

  list(employeeId: string) {
    return this.prisma.familyMember.findMany({ where: { employeeId }, orderBy: [{ status: 'asc' }, { birthDate: 'asc' }] });
  }

  history(id: string) {
    return this.prisma.familyMemberChange.findMany({ where: { familyMemberId: id }, orderBy: { changedAt: 'asc' } });
  }

  private normRun(run?: string | null) {
    if (!run?.trim()) return null;
    const c = checkRut(run);
    if (!c.valid) throw new BadRequestException(c.reason === 'DV' ? `RUN ${run}: dígito verificador inválido (corresponde ${c.expectedDv})` : `RUN ${run}: formato inválido`);
    return c.normalized;
  }

  /** Reglas de estado: reconocida exige inicio del reconocimiento; pago autorizado exige además la entidad. */
  private assertStatus(s: { status: string; recognitionFrom: Date | null; recognitionTo: Date | null; administeringEntity: string | null; chargeType: string | null; relationship: string }) {
    if ((s.status === 'RECONOCIDA' || s.status === 'PAGO_AUTORIZADO') && !s.recognitionFrom) throw new BadRequestException('Una carga reconocida requiere la fecha de inicio del reconocimiento');
    if (s.status === 'PAGO_AUTORIZADO' && !s.administeringEntity) throw new BadRequestException('Una carga con pago autorizado requiere la entidad administradora');
    if (s.recognitionFrom && s.recognitionTo && s.recognitionTo < s.recognitionFrom) throw new BadRequestException('El término del reconocimiento no puede ser anterior a su inicio');
    if (s.chargeType === 'MATERNAL' && s.relationship !== 'HIJO' && s.relationship !== 'OTRO') throw new BadRequestException('La carga maternal corresponde al hijo en gestación (parentesco HIJO)');
  }

  async create(employeeId: string, dto: FamilyMemberDto, user: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, rut: true } });
    if (!emp) throw new NotFoundException('Colaborador no encontrado');
    const run = this.normRun(dto.run);
    if (run && run === emp.rut) throw new BadRequestException('El RUN del integrante es el del propio colaborador');
    const data = {
      employeeId, run, firstNames: dto.firstNames.trim(), lastNames: dto.lastNames.trim(), birthDate: day(dto.birthDate), sex: dto.sex ?? null,
      relationship: dto.relationship, chargeType: dto.chargeType ?? null, status: dto.status ?? 'REGISTRADO', validFrom: day(dto.validFrom)!,
      recognitionFrom: day(dto.recognitionFrom), recognitionTo: day(dto.recognitionTo), administeringEntity: dto.administeringEntity ?? null,
      recognitionDocument: dto.recognitionDocument ?? null, authorizedAt: day(dto.authorizedAt), notes: dto.notes ?? null, createdBy: user, updatedBy: user,
    };
    this.assertStatus(data);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (run) {
          const dup = await tx.familyMember.findFirst({ where: { employeeId, run } });
          if (dup) throw new ConflictException(`El RUN ${run} ya está registrado en el grupo familiar del colaborador`);
        }
        const m = await tx.familyMember.create({ data });
        await tx.familyMemberChange.create({ data: { familyMemberId: m.id, action: 'ALTA', after: snapshot(m), changedBy: user } });
        return m;
      });
    } catch (e) { if (e instanceof ConflictException || e instanceof BadRequestException) throw e; rethrowAsHttpError(e); }
  }

  async update(id: string, dto: UpdateFamilyMemberDto, user: string) {
    const m = await this.prisma.familyMember.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Integrante no encontrado');
    if (m.status === 'EXTINGUIDA') throw new ConflictException('Un integrante extinguido no se modifica (se conserva su historial)');
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo de la modificación');
    const next = {
      run: dto.run !== undefined ? this.normRun(dto.run) : m.run, firstNames: dto.firstNames ?? m.firstNames, lastNames: dto.lastNames ?? m.lastNames,
      birthDate: dto.birthDate !== undefined ? day(dto.birthDate) : m.birthDate, sex: dto.sex ?? m.sex, relationship: dto.relationship ?? m.relationship,
      chargeType: dto.chargeType ?? m.chargeType, status: dto.status ?? m.status,
      recognitionFrom: dto.recognitionFrom !== undefined ? day(dto.recognitionFrom) : m.recognitionFrom, recognitionTo: dto.recognitionTo !== undefined ? day(dto.recognitionTo) : m.recognitionTo,
      administeringEntity: dto.administeringEntity ?? m.administeringEntity, recognitionDocument: dto.recognitionDocument ?? m.recognitionDocument,
      authorizedAt: dto.authorizedAt !== undefined ? day(dto.authorizedAt) : m.authorizedAt, notes: dto.notes ?? m.notes,
    };
    this.assertStatus(next);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const u = await tx.familyMember.update({ where: { id }, data: { ...next, updatedBy: user } });
        await tx.familyMemberChange.create({ data: { familyMemberId: id, action: dto.recognitionDocument && dto.recognitionDocument !== m.recognitionDocument ? 'DOCUMENTO' : 'MODIFICACION', before: snapshot(m), after: snapshot(u), reason: dto.reason.trim(), changedBy: user } });
        return u;
      });
    } catch (e) { rethrowAsHttpError(e); }
  }

  async extinguish(id: string, dto: ExtinguishDto, user: string) {
    const m = await this.prisma.familyMember.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Integrante no encontrado');
    if (m.status === 'EXTINGUIDA') throw new ConflictException('El integrante ya está extinguido');
    const date = day(dto.date)!;
    if (date < m.validFrom) throw new BadRequestException('La extinción no puede ser anterior al registro del integrante');
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.familyMember.update({
        where: { id },
        data: { status: 'EXTINGUIDA', validTo: date, recognitionTo: m.recognitionFrom && (!m.recognitionTo || m.recognitionTo > date) ? date : m.recognitionTo, extinctionReason: dto.reason, updatedBy: user },
      });
      await tx.familyMemberChange.create({ data: { familyMemberId: id, action: 'EXTINCION', before: snapshot(m), after: snapshot(u), reason: dto.reason, changedBy: user } });
      return u;
    });
  }
}

function snapshot(m: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) if (!['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'id', 'employeeId'].includes(k)) out[k] = v instanceof Date ? dk(v) : v;
  return out as never;
}
