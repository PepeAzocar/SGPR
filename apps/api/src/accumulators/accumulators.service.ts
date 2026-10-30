import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { accumulatorCycle, ACCUMULATOR_PREFIX, LEGAL_DEDUCTIONS, MEMBER_FLAGS, MEMBER_SELECTORS, MEMBER_TYPES, memberMatches } from '../payroll-engine/accumulators.js';
import { EMPLOYER_LEGAL_CODES, INFORMATIVE_LEGAL_CODES, systemConceptCategory } from '../payroll-run/system-concepts.js';

const dateOf = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00.000Z`);
const include = { versions: { orderBy: { version: 'desc' as const }, include: { members: true } } };
export interface MemberInput { selector: string; value: string; include?: boolean; sign?: number; factor?: number | string; notes?: string | null }
export interface VersionInput { effectiveFrom: string; effectiveTo?: string | null; rounding?: string; notes?: string | null; members: MemberInput[] }

/**
 * Acumuladores parametrizables: los del SISTEMA proyectan bases y totales legales (solo lectura);
 * los CONFIGURABLES suman las líneas que cumplen sus miembros. Versiones con vigencia; una sola
 * activa; al activar, la anterior rige hasta el día previo.
 */
@Injectable()
export class AccumulatorsService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.payrollAccumulator.findMany({ include, orderBy: [{ kind: 'desc' }, { code: 'asc' }] });
  }

  async get(id: string) {
    const a = await this.prisma.payrollAccumulator.findUnique({ where: { id }, include });
    if (!a) throw new NotFoundException('Acumulador no encontrado');
    return a;
  }

  async create(dto: { code: string; name: string; description?: string; category: string }, user?: string) {
    if (!/^[A-Z0-9_]{2,40}$/.test(dto.code ?? '')) throw new BadRequestException('Código: 2 a 40 caracteres en mayúsculas, números o guion bajo');
    if (!['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'].includes(dto.category)) throw new BadRequestException('Categoría inválida');
    if (await this.prisma.payrollAccumulator.findUnique({ where: { code: dto.code } })) throw new BadRequestException(`Ya existe el acumulador ${dto.code}`);
    return this.prisma.payrollAccumulator.create({ data: { code: dto.code, name: dto.name, description: dto.description ?? null, kind: 'CONFIGURABLE', category: dto.category, isSystem: false, createdBy: user ?? null }, include });
  }

  async update(id: string, dto: { name?: string; description?: string; isActive?: boolean }) {
    const a = await this.get(id);
    if (a.isSystem && dto.isActive === false) throw new BadRequestException('Un acumulador del sistema no se desactiva');
    if (dto.isActive === false) {
      const readers = await this.prisma.payrollFormula.count({ where: { status: 'ACTIVE', OR: [{ formulaExpression: { contains: `${ACCUMULATOR_PREFIX}${a.code}` } }, { conditions: { string_contains: `${ACCUMULATOR_PREFIX}${a.code}` } }] } }).catch(() => 0);
      if (readers) throw new BadRequestException(`Lo leen ${readers} fórmula(s) activas: desactívelas antes`);
    }
    return this.prisma.payrollAccumulator.update({ where: { id }, data: { name: dto.name, description: dto.description, isActive: dto.isActive }, include });
  }

  private async validate(accumulatorCode: string, v: VersionInput) {
    const errors: string[] = [];
    if (!v.effectiveFrom) errors.push('Indique la vigencia desde');
    if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) errors.push('La vigencia hasta es anterior a la vigencia desde');
    if (v.rounding && !['PESO', 'NINGUNO'].includes(v.rounding)) errors.push('Redondeo inválido');
    if (!v.members?.some((m) => m.include !== false)) errors.push('Agregue al menos un miembro de inclusión');
    const concepts = new Set((await this.prisma.payrollConcept.findMany({ select: { code: true } })).map((c) => c.code));
    const accs = await this.prisma.payrollAccumulator.findMany({ include: { versions: { where: { status: 'ACTIVE' }, include: { members: true } } } });
    const seen = new Set<string>();
    for (const m of v.members ?? []) {
      const key = `${m.selector}:${m.value}:${m.include !== false}`;
      if (seen.has(key)) errors.push(`Miembro duplicado: ${m.selector} ${m.value}`);
      seen.add(key);
      if (!(MEMBER_SELECTORS as readonly string[]).includes(m.selector)) errors.push(`Selector inválido: ${m.selector}`);
      else if (m.selector === 'CONCEPTO' && !concepts.has(m.value)) errors.push(`Concepto inexistente: ${m.value}`);
      else if (m.selector === 'MARCA' && !(MEMBER_FLAGS as readonly string[]).includes(m.value)) errors.push(`Marca inválida: ${m.value} (${MEMBER_FLAGS.join(', ')})`);
      else if (m.selector === 'TIPO' && !(MEMBER_TYPES as readonly string[]).includes(m.value)) errors.push(`Tipo inválido: ${m.value} (${MEMBER_TYPES.join(', ')})`);
      else if (m.selector === 'ACUMULADOR' && !accs.some((a) => a.code === m.value)) errors.push(`Acumulador inexistente: ${m.value}`);
      if (m.selector === 'ACUMULADOR' && m.include === false) errors.push('Un acumulador solo se suma o resta (signo), no se excluye');
      if (m.sign !== undefined && ![1, -1].includes(Number(m.sign))) errors.push('Signo: 1 o -1');
      if (m.factor !== undefined && !(Number(m.factor) > 0)) errors.push('Factor: mayor que 0');
    }
    const graph = accs.map((a) => ({ code: a.code, members: (a.code === accumulatorCode ? v.members : a.versions[0]?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include !== false, sign: Number(m.sign ?? 1), factor: String(m.factor ?? 1) })) }));
    if (!graph.some((g) => g.code === accumulatorCode)) graph.push({ code: accumulatorCode, members: v.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include !== false, sign: Number(m.sign ?? 1), factor: String(m.factor ?? 1) })) });
    const cycle = accumulatorCycle(graph);
    if (cycle) errors.push(`Dependencia circular entre acumuladores: ${cycle.join(' → ')}`);
    if (errors.length) throw new BadRequestException(errors.join(' · '));
  }

  private memberData(m: MemberInput) {
    return { selector: m.selector, value: m.value, include: m.include !== false, sign: Number(m.sign ?? 1), factor: new Prisma.Decimal(String(m.factor ?? 1)), notes: m.notes ?? null };
  }

  async createVersion(id: string, v: VersionInput, user?: string) {
    const a = await this.get(id);
    if (a.kind === 'SISTEMA') throw new BadRequestException('Un acumulador del sistema proyecta una base o total legal: no admite miembros');
    await this.validate(a.code, v);
    const last = a.versions[0];
    await this.prisma.payrollAccumulatorVersion.create({
      data: { accumulatorId: id, version: (last?.version ?? 0) + 1, effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, rounding: v.rounding ?? 'NINGUNO', notes: v.notes ?? null, createdBy: user ?? null, members: { create: v.members.map((m) => this.memberData(m)) } },
    });
    return this.get(id);
  }

  async updateVersion(versionId: string, v: VersionInput) {
    const cur = await this.prisma.payrollAccumulatorVersion.findUnique({ where: { id: versionId }, include: { accumulator: true } });
    if (!cur) throw new NotFoundException('Versión no encontrada');
    if (cur.status !== 'DRAFT') throw new BadRequestException('Solo se edita una versión en borrador: cree una versión nueva');
    await this.validate(cur.accumulator.code, v);
    await this.prisma.$transaction([
      this.prisma.payrollAccumulatorMember.deleteMany({ where: { versionId } }),
      this.prisma.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, rounding: v.rounding ?? 'NINGUNO', notes: v.notes ?? null, members: { create: v.members.map((m) => this.memberData(m)) } } }),
    ]);
    return this.get(cur.accumulatorId);
  }

  async activate(versionId: string, user?: string) {
    const v = await this.prisma.payrollAccumulatorVersion.findUnique({ where: { id: versionId }, include: { accumulator: true, members: true } });
    if (!v) throw new NotFoundException('Versión no encontrada');
    if (v.status !== 'DRAFT') throw new BadRequestException(`Solo se activa una versión en borrador (estado ${v.status})`);
    await this.validate(v.accumulator.code, { effectiveFrom: v.effectiveFrom.toISOString(), effectiveTo: v.effectiveTo?.toISOString() ?? null, rounding: v.rounding, members: v.members.map((m) => ({ ...m, factor: m.factor.toString() })) });
    await this.prisma.$transaction(async (tx) => {
      const prev = await tx.payrollAccumulatorVersion.findFirst({ where: { accumulatorId: v.accumulatorId, status: 'ACTIVE' } });
      if (prev) {
        const until = new Date(v.effectiveFrom.getTime() - 86_400_000);
        await tx.payrollAccumulatorVersion.update({ where: { id: prev.id }, data: { status: 'INACTIVE', effectiveTo: !prev.effectiveTo || prev.effectiveTo > until ? until : prev.effectiveTo } });
      }
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', activatedBy: user ?? null, activatedAt: new Date() } });
    });
    return this.get(v.accumulatorId);
  }

  /**
   * Asocia un concepto a un acumulador configurable: crea una versión nueva (borrador) con los
   * miembros vigentes más el concepto, desde la fecha indicada; la activa si se pide.
   */
  async associateConcept(id: string, dto: { conceptCode: string; effectiveFrom: string; sign?: number; factor?: number; activate?: boolean }, user?: string) {
    const a = await this.get(id);
    if (a.kind === 'SISTEMA') throw new BadRequestException('Los acumuladores del sistema se alimentan por las reglas legales del régimen');
    const base = a.versions.find((x) => x.status === 'ACTIVE') ?? a.versions[0];
    const members: MemberInput[] = (base?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString(), notes: m.notes }));
    if (members.some((m) => m.selector === 'CONCEPTO' && m.value === dto.conceptCode && m.include !== false)) throw new BadRequestException(`${dto.conceptCode} ya es miembro de ${a.code}`);
    members.push({ selector: 'CONCEPTO', value: dto.conceptCode, include: true, sign: dto.sign ?? 1, factor: dto.factor ?? 1, notes: 'Asociado desde el concepto' });
    const draft = a.versions.find((x) => x.status === 'DRAFT');
    const updated = draft ? await this.updateVersion(draft.id, { effectiveFrom: dto.effectiveFrom, rounding: draft.rounding, members }) : await this.createVersion(id, { effectiveFrom: dto.effectiveFrom, rounding: base?.rounding ?? 'NINGUNO', members }, user);
    if (dto.activate) return this.activate(updated.versions.find((x) => x.status === 'DRAFT')!.id, user);
    return updated;
  }

  /** Dependencias: conceptos que alimentan cada acumulador y fórmulas que lo leen. */
  async dependencies() {
    const [accs, concepts, formulas] = await Promise.all([
      this.prisma.payrollAccumulator.findMany({ include: { versions: { where: { status: 'ACTIVE' }, include: { members: true } } } }),
      this.prisma.payrollConcept.findMany({ where: { isActive: true }, select: { code: true, name: true, type: true, isEmployerContribution: true, pensionTaxable: true, healthTaxable: true, afcTaxable: true, incomeTaxable: true } }),
      this.prisma.payrollFormula.findMany({ where: { status: { in: ['ACTIVE', 'DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'] } }, select: { id: true, version: true, status: true, stage: true, formulaExpression: true, conditions: true, concept: { select: { code: true } } } }),
    ]);
    return accs.map((a) => {
      const members = a.versions[0]?.members ?? [];
      const feeds = a.kind === 'SISTEMA' ? [] : concepts.filter((c) => !INFORMATIVE_LEGAL_CODES.has(c.code)).filter((c) => {
        // Conceptos legales: las marcas con que el motor emite sus líneas (no las del mantenedor).
        const legal = systemConceptCategory(c.code);
        const employer = c.isEmployerContribution || EMPLOYER_LEGAL_CODES.has(c.code);
        const earning = c.type === 'EARNING' && !employer;
        const taxable = legal ? legal === 'TAXABLE' : null;
        const flags = (on: boolean) => earning && (taxable ?? on);
        const facts = { code: c.code, type: employer ? 'APORTE' : earning ? 'HABER' : 'DESCUENTO', flags: new Set<string>([...(flags(c.pensionTaxable) ? ['IMPONIBLE'] : []), ...(flags(c.healthTaxable) ? ['SALUD'] : []), ...(flags(c.afcTaxable) ? ['AFC'] : []), ...(flags(c.incomeTaxable) ? ['TRIBUTABLE'] : []), ...(!employer && LEGAL_DEDUCTIONS.has(c.code) ? ['LEGAL'] : [])]) };
        return members.some((m) => m.include && m.selector !== 'ACUMULADOR' && memberMatches(m, facts)) && !members.some((m) => !m.include && memberMatches(m, facts));
      }).map((c) => c.code);
      const token = `${ACCUMULATOR_PREFIX}${a.code}`;
      const readers = formulas.filter((f) => f.formulaExpression.includes(token) || JSON.stringify(f.conditions ?? []).includes(token)).map((f) => ({ concept: f.concept.code, version: f.version, status: f.status, stage: f.stage }));
      return { code: a.code, kind: a.kind, source: a.source, feeds, dependsOn: members.filter((m) => m.selector === 'ACUMULADOR').map((m) => m.value), readers };
    });
  }
}
