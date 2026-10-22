import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { dayOfDate, toDateOnly } from '../common/utils/date-only.js';

/** Regímenes con tabla de factores de bienios (BIE-001). */
export const BIENNIUM_REGIMES = ['CODIGO_TRABAJO', 'LEY_19070', 'LEY_19378', 'LEY_19464'];
export const MAX_BIENNIUM_POSITION = 15;

export interface FactorTableInput {
  laborRegimeId: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  source?: string;
  notes?: string;
  factors: Array<{ bienniumNumber: number; factor: number | string }>;
}

const include = { laborRegime: { select: { id: true, code: true, name: true } }, factors: { orderBy: { bienniumNumber: 'asc' as const } } };

/**
 * BIE-001 — Tabla de factores de bienios por régimen: 16 posiciones (0 a 15 bienios), factor
 * de 3 enteros y 4 decimales, versiones con vigencia, sin duplicados ni superposiciones.
 * Los factores los ingresa el operador; el sistema no propone valores.
 */
@Injectable()
export class BienniumFactorsService {
  constructor(private readonly prisma: PrismaService) {}

  regimes() {
    return this.prisma.laborRegime.findMany({ where: { code: { in: BIENNIUM_REGIMES } }, select: { id: true, code: true, name: true, engineRegime: true }, orderBy: { code: 'asc' } });
  }

  findAll(laborRegimeId?: string) {
    return this.prisma.bienniumFactorTable.findMany({ where: laborRegimeId ? { laborRegimeId } : {}, include, orderBy: [{ laborRegimeId: 'asc' }, { version: 'desc' }] });
  }

  private async validate(d: FactorTableInput) {
    const regime = await this.prisma.laborRegime.findUnique({ where: { id: d.laborRegimeId }, select: { code: true } });
    if (!regime || !BIENNIUM_REGIMES.includes(regime.code)) throw new BadRequestException(`El régimen no admite tabla de factores de bienios (regímenes: ${BIENNIUM_REGIMES.join(', ')})`);
    const from = toDateOnly(d.effectiveFrom) as Date, to = d.effectiveTo ? (toDateOnly(d.effectiveTo) as Date) : null;
    if (!(from instanceof Date) || Number.isNaN(from.getTime())) throw new BadRequestException('Vigencia desde inválida (AAAA-MM-DD)');
    if (to && (Number.isNaN(to.getTime()) || to < from)) throw new BadRequestException('Vigencia hasta inválida o anterior a la de inicio');
    const numbers = d.factors.map((f) => f.bienniumNumber);
    if (d.factors.length !== MAX_BIENNIUM_POSITION + 1 || new Set(numbers).size !== numbers.length || numbers.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_BIENNIUM_POSITION)) {
      throw new BadRequestException(`La tabla requiere exactamente un factor por cada número de bienios de 0 a ${MAX_BIENNIUM_POSITION} (16 posiciones, sin duplicados)`);
    }
    for (const f of d.factors) {
      const text = String(f.factor).trim();
      if (!/^\d{1,3}(\.\d{1,4})?$/.test(text)) throw new BadRequestException(`Factor de ${f.bienniumNumber} bienio(s) inválido: '${text}' (decimal de hasta 3 enteros y 4 decimales, no negativo)`);
    }
    return { from, to };
  }

  async create(d: FactorTableInput, user: string | null) {
    const { from, to } = await this.validate(d);
    const last = await this.prisma.bienniumFactorTable.findFirst({ where: { laborRegimeId: d.laborRegimeId }, orderBy: { version: 'desc' }, select: { version: true } });
    return this.prisma.bienniumFactorTable.create({
      data: {
        laborRegimeId: d.laborRegimeId, version: (last?.version ?? 0) + 1, effectiveFrom: from, effectiveTo: to, source: d.source, notes: d.notes, createdBy: user,
        factors: { create: d.factors.map((f) => ({ bienniumNumber: f.bienniumNumber, factor: new Prisma.Decimal(String(f.factor)) })) },
      },
      include,
    });
  }

  private async draft(id: string) {
    const t = await this.prisma.bienniumFactorTable.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Tabla de factores no encontrada');
    if (t.status !== 'DRAFT') throw new BadRequestException('Solo una versión en borrador se modifica o elimina; para cambiar factores vigentes cree una nueva versión');
    return t;
  }

  async update(id: string, d: FactorTableInput) {
    const current = await this.draft(id);
    const { from, to } = await this.validate({ ...d, laborRegimeId: current.laborRegimeId });
    return this.prisma.$transaction(async (tx) => {
      await tx.bienniumFactor.deleteMany({ where: { tableId: id } });
      return tx.bienniumFactorTable.update({
        where: { id },
        data: { effectiveFrom: from, effectiveTo: to, source: d.source, notes: d.notes, factors: { create: d.factors.map((f) => ({ bienniumNumber: f.bienniumNumber, factor: new Prisma.Decimal(String(f.factor)) })) } },
        include,
      });
    });
  }

  async remove(id: string) {
    await this.draft(id);
    return this.prisma.bienniumFactorTable.delete({ where: { id } });
  }

  /**
   * Activa una versión: la versión activa anterior abierta que comenzó antes se cierra el día
   * previo al inicio de la nueva; cualquier otra superposición se rechaza.
   */
  async activate(id: string, user: string | null) {
    const t = await this.prisma.bienniumFactorTable.findUnique({ where: { id }, include: { factors: true } });
    if (!t) throw new NotFoundException('Tabla de factores no encontrada');
    if (t.status !== 'DRAFT') throw new BadRequestException(`Una versión ${t.status} no se activa`);
    if (t.factors.length !== MAX_BIENNIUM_POSITION + 1) throw new BadRequestException('La tabla requiere los 16 factores (0 a 15 bienios)');
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.bienniumFactorTable.findMany({ where: { laborRegimeId: t.laborRegimeId, status: 'ACTIVE' } });
      for (const a of active) {
        const overlaps = a.effectiveFrom <= (t.effectiveTo ?? new Date('9999-12-31')) && t.effectiveFrom <= (a.effectiveTo ?? new Date('9999-12-31'));
        if (!overlaps) continue;
        if (a.effectiveFrom < t.effectiveFrom && (a.effectiveTo === null || a.effectiveTo >= t.effectiveFrom)) {
          const close = new Date(t.effectiveFrom.getTime() - 86_400_000);
          await tx.bienniumFactorTable.update({ where: { id: a.id }, data: { effectiveTo: close } });
        } else {
          throw new ConflictException(`La vigencia ${dayOfDate(t.effectiveFrom)} a ${t.effectiveTo ? dayOfDate(t.effectiveTo) : 'vigente'} se superpone con la versión ${a.version} activa (${dayOfDate(a.effectiveFrom)} a ${a.effectiveTo ? dayOfDate(a.effectiveTo) : 'vigente'})`);
        }
      }
      return tx.bienniumFactorTable.update({ where: { id }, data: { status: 'ACTIVE', activatedBy: user, activatedAt: new Date() }, include });
    });
  }

  async deactivate(id: string) {
    const t = await this.prisma.bienniumFactorTable.findUnique({ where: { id } });
    if (!t || t.status !== 'ACTIVE') throw new BadRequestException('Solo una versión activa se desactiva');
    return this.prisma.bienniumFactorTable.update({ where: { id }, data: { status: 'INACTIVE' }, include });
  }
}
