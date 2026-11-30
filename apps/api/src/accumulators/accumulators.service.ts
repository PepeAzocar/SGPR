import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdentityService } from '../common/identity/identity.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import {
  ACCUMULATOR_PREFIX, ACCUMULATOR_STAGES, computeAccumulators, dependencyCycle, duplicateContributions, includesConcept, LEGAL_DEDUCTIONS, LOCAL_PREFIX, MEMBER_FLAGS,
  LEGAL_PRIMARY, MEMBER_SELECTORS, MEMBER_TYPES, POST_SOURCES, QUADRANTS, QUADRANT_LABELS, type AccumulatorDef, type AccumulatorMemberDef, type Quadrant,
} from '../payroll-engine/accumulators.js';
import { Dec, type OutLine } from '../payroll-run/calculation-types.js';
import { evaluateFormulaDecimal } from '../payroll-formulas/formula-engine.js';
import { isLegalConcept } from '../payroll-engine/configurable-formulas.js';
import { buildEdges, loadConceptCatalog, loadGraphAccumulators, loadGraphFormulas, reach, type ConceptCatalogRow, type GraphAccumulator } from './accumulator-graph.js';

const dateOf = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00.000Z`);
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const DAY = 86_400_000;
const include = {
  versions: { orderBy: { version: 'desc' as const }, include: { members: true } },
  legalEntity: { select: { id: true, code: true, name: true } },
  laborRegime: { select: { id: true, code: true, name: true } },
  targetGroup: { select: { id: true, code: true, name: true } },
};
const CATEGORIES = ['HABERES', 'DESCUENTOS', 'BASE', 'TOTAL', 'APORTES', 'INFORMATIVO'];
export interface MemberInput { selector: string; value: string; include?: boolean; sign?: number; factor?: number | string; notes?: string | null }
export interface VersionInput { effectiveFrom: string; effectiveTo?: string | null; rounding?: string; stage?: string; notes?: string | null; members: MemberInput[] }
export interface CreateInput { kind?: 'LOCAL' | 'CONFIGURABLE'; code: string; name: string; description?: string | null; purpose?: string | null; category: string; legalEntityId?: string | null; laborRegimeId?: string | null; targetGroupId?: string | null }
type Acc = Prisma.PayrollAccumulatorGetPayload<{ include: typeof include }>;
type Tx = Prisma.TransactionClient | PrismaService;
const memberDef = (m: MemberInput): AccumulatorMemberDef => ({ selector: m.selector, value: m.value, include: m.include !== false, sign: Number(m.sign ?? 1), factor: String(m.factor ?? 1) });

/**
 * Acumuladores de nómina (ACUM-01). Clases: LEGAL (cuatro cuadrantes de la clasificación legal de haberes,
 * protegidos), SISTEMA (proyecciones de bases y totales del motor, solo lectura), CONFIGURABLE (comunes a
 * todas las empresas, C3.0) y LOCAL (por empresa, prefijo LOC_). Composición por versiones con fecha efectiva;
 * los LOCALES siguen el circuito Borrador › Enviada a validación › Aprobada (otra persona) › Activa; la
 * anterior rige hasta el día previo. Auditoría inmutable; sin eliminación física; nóminas cerradas protegidas.
 */
@Injectable()
export class AccumulatorsService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly scope?: EmployerScopeService, @Optional() private readonly identity?: IdentityService) {}

  // ── Consulta ───────────────────────────────────────────────────────────────────────────────────────
  async list() {
    const s = (await this.scope?.current()) ?? null;
    return this.prisma.payrollAccumulator.findMany({
      where: s ? { OR: [{ legalEntityId: null }, { legalEntityId: { in: s } }] } : {},
      include, orderBy: [{ kind: 'asc' }, { code: 'asc' }],
    });
  }

  async get(id: string): Promise<Acc> {
    const a = await this.prisma.payrollAccumulator.findUnique({ where: { id }, include });
    if (!a) throw new NotFoundException('Acumulador no encontrado');
    if (a.legalEntityId) await this.scope?.assert([a.legalEntityId]);
    return a;
  }

  private async audit(tx: Tx, accumulatorId: string, versionId: string | null, action: string, user: string | undefined, detail?: Record<string, unknown>) {
    await tx.payrollAccumulatorAudit.create({ data: { accumulatorId, versionId, action, performedBy: user ?? null, detail: (detail ?? {}) as Prisma.InputJsonValue } });
  }

  async history(id: string) {
    const a = await this.get(id);
    const audits = await this.prisma.payrollAccumulatorAudit.findMany({ where: { accumulatorId: id }, orderBy: { createdAt: 'asc' } });
    const usage = await this.prisma.payrollResultAccumulator.groupBy({ by: ['accumulatorVersionId'], where: { accumulatorVersionId: { in: a.versions.map((v) => v.id) } }, _count: { _all: true } });
    return { accumulator: a, audits, usage: usage.map((u) => ({ versionId: u.accumulatorVersionId, results: u._count._all })) };
  }

  // ── Ficha ──────────────────────────────────────────────────────────────────────────────────────────
  async create(dto: CreateInput, user?: string) {
    const kind = dto.kind ?? 'LOCAL';
    if (!CATEGORIES.includes(dto.category)) throw new BadRequestException('Categoría inválida');
    if (!dto.name?.trim()) throw new BadRequestException('Indique el nombre');
    let code = (dto.code ?? '').trim().toUpperCase();
    if (kind === 'LOCAL') {
      if (!dto.legalEntityId) throw new BadRequestException('Un acumulador local pertenece a una empresa: indíquela');
      await this.scope?.assert([dto.legalEntityId]);
      if (!code.startsWith(LOCAL_PREFIX)) code = `${LOCAL_PREFIX}${code}`;
      if (!/^LOC_[A-Z0-9_]{2,36}$/.test(code)) throw new BadRequestException('Código: LOC_ seguido de 2 a 36 caracteres en mayúsculas, números o guion bajo');
      if (!(await this.prisma.legalEntity.findUnique({ where: { id: dto.legalEntityId }, select: { id: true } }))) throw new BadRequestException('Empresa inexistente');
    } else {
      // Configurable común (afecta a todas las empresas): privilegio de alcance global.
      await this.scope?.assertGlobal('Un acumulador configurable común');
      if (!/^[A-Z0-9_]{2,40}$/.test(code)) throw new BadRequestException('Código: 2 a 40 caracteres en mayúsculas, números o guion bajo');
      if (code.startsWith(LOCAL_PREFIX)) throw new BadRequestException(`El prefijo ${LOCAL_PREFIX} está reservado para los acumuladores locales de una empresa`);
    }
    await this.assertScopeRefs(dto.laborRegimeId, dto.targetGroupId);
    const dup = await this.prisma.payrollAccumulator.findFirst({ where: { code, legalEntityId: kind === 'LOCAL' ? dto.legalEntityId : null } });
    if (dup) throw new BadRequestException(`Ya existe el acumulador ${code}${kind === 'LOCAL' ? ' en esta empresa' : ''}`);
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.payrollAccumulator.create({
        data: { code, name: dto.name.trim(), description: dto.description ?? null, purpose: dto.purpose ?? null, kind, category: dto.category, isSystem: false, legalEntityId: kind === 'LOCAL' ? dto.legalEntityId : null, laborRegimeId: dto.laborRegimeId || null, targetGroupId: dto.targetGroupId || null, createdBy: user ?? null },
        include,
      });
      await this.audit(tx, a.id, null, 'CREAR', user, { code, kind, legalEntityId: a.legalEntityId, laborRegimeId: a.laborRegimeId, targetGroupId: a.targetGroupId, purpose: a.purpose });
      return a;
    });
  }

  private async assertScopeRefs(laborRegimeId?: string | null, targetGroupId?: string | null) {
    if (laborRegimeId && !(await this.prisma.laborRegime.findUnique({ where: { id: laborRegimeId }, select: { id: true } }))) throw new BadRequestException('Régimen laboral inexistente');
    if (targetGroupId) {
      const g = await this.prisma.payrollTargetGroup.findUnique({ where: { id: targetGroupId }, select: { isActive: true, code: true } });
      if (!g) throw new BadRequestException('Grupo objetivo inexistente');
      if (!g.isActive) throw new BadRequestException(`El grupo objetivo ${g.code} está desactivado`);
    }
  }

  async update(id: string, dto: { name?: string; description?: string; purpose?: string; isActive?: boolean; laborRegimeId?: string | null; targetGroupId?: string | null }, user?: string) {
    const a = await this.get(id);
    if (a.kind === 'LEGAL' || a.kind === 'SISTEMA') throw new BadRequestException(`Un acumulador ${a.kind === 'LEGAL' ? 'legal' : 'del sistema'} es protegido: no se modifica`);
    if (!a.legalEntityId) await this.scope?.assertGlobal('Un acumulador configurable común');
    const used = a.versions.some((v) => v.activatedAt);
    if (dto.isActive === false && used) throw new BadRequestException('Un acumulador que ya rigió no se desactiva: inactívelo con fecha efectiva (conserva la historia)');
    if ((dto.laborRegimeId !== undefined && dto.laborRegimeId !== a.laborRegimeId) || (dto.targetGroupId !== undefined && dto.targetGroupId !== a.targetGroupId)) {
      if (used) throw new BadRequestException('El régimen y el grupo objetivo de un acumulador que ya rigió no se cambian: copie el acumulador');
      await this.assertScopeRefs(dto.laborRegimeId, dto.targetGroupId);
    }
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.payrollAccumulator.update({ where: { id }, data: { name: dto.name, description: dto.description, purpose: dto.purpose, isActive: dto.isActive, laborRegimeId: dto.laborRegimeId === undefined ? undefined : dto.laborRegimeId || null, targetGroupId: dto.targetGroupId === undefined ? undefined : dto.targetGroupId || null }, include });
      await this.audit(tx, id, null, dto.isActive === false ? 'DESCARTAR' : 'EDITAR_FICHA', user, { antes: { name: a.name, description: a.description, purpose: a.purpose, laborRegimeId: a.laborRegimeId, targetGroupId: a.targetGroupId, isActive: a.isActive }, despues: dto });
      return r;
    });
  }

  /** Copia (de cualquier acumulador no del sistema) a un acumulador LOCAL nuevo, con un borrador v1. */
  async copy(id: string, dto: { code: string; name: string; legalEntityId?: string | null; effectiveFrom: string }, user?: string) {
    const src = await this.get(id);
    if (src.kind === 'SISTEMA') throw new BadRequestException('Un acumulador del sistema proyecta una base del motor: no tiene composición que copiar');
    const base = src.versions.find((v) => v.status === 'ACTIVE') ?? src.versions[0];
    const target = await this.create({ kind: 'LOCAL', code: dto.code, name: dto.name, description: src.description, purpose: src.purpose, category: src.category, legalEntityId: dto.legalEntityId ?? src.legalEntityId, laborRegimeId: src.laborRegimeId, targetGroupId: src.targetGroupId }, user);
    await this.prisma.payrollAccumulator.update({ where: { id: target.id }, data: { copiedFromId: src.id } });
    await this.audit(this.prisma, target.id, null, 'COPIAR', user, { origen: src.code, origenId: src.id, version: base?.version ?? null });
    if (!base) return this.get(target.id);
    return this.createVersion(target.id, { effectiveFrom: dto.effectiveFrom, rounding: base.rounding, stage: base.stage, notes: `Copia de ${src.code} v${base.version}`, members: base.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString(), notes: m.notes })) }, user);
  }

  // ── Validación de una composición ──────────────────────────────────────────────────────────────────
  /**
   * Errores (impiden guardar, enviar, aprobar o activar) y advertencias. Reglas: selectores y valores del
   * catálogo; conceptos activos, no modelos de biblioteca y compatibles con el régimen del acumulador; un
   * acumulador miembro visible desde su empresa y legible en su etapa; etapa PRE solo con conceptos
   * calculados antes de las fórmulas PRE; sin duplicación de importes; sin ciclos concepto ↔ acumulador ↔ fórmula.
   */
  async check(a: Pick<Acc, 'id' | 'code' | 'kind' | 'legalEntityId' | 'laborRegimeId'>, v: VersionInput) {
    const errors: string[] = [], warnings: string[] = [];
    const stage = v.stage ?? 'POST';
    if (!v.effectiveFrom) errors.push('Indique la vigencia desde');
    if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) errors.push('La vigencia hasta es anterior a la vigencia desde');
    if (v.rounding && !['PESO', 'NINGUNO'].includes(v.rounding)) errors.push('Redondeo inválido');
    if (!(ACCUMULATOR_STAGES as readonly string[]).includes(stage)) errors.push(`Etapa inválida: ${stage} (PRE, POST o FINAL)`);
    if (!v.members?.some((m) => m.include !== false)) errors.push('Agregue al menos un miembro de inclusión');
    const [catalog, accs, formulas] = await Promise.all([loadConceptCatalog(this.prisma), loadGraphAccumulators(this.prisma, a.legalEntityId), loadGraphFormulas(this.prisma, a.legalEntityId)]);
    const conceptBy = new Map(catalog.map((c) => [c.code, c]));
    const accBy = new Map(accs.map((x) => [x.code, x]));
    const configurableStages = new Map<string, Set<string>>();
    for (const f of formulas) { const s = configurableStages.get(f.conceptCode) ?? new Set<string>(); s.add(f.stage); configurableStages.set(f.conceptCode, s); }
    const seen = new Set<string>();
    for (const m of v.members ?? []) {
      const key = `${m.selector}:${m.value}:${m.include !== false}`;
      if (seen.has(key)) errors.push(`Miembro duplicado: ${m.selector} ${m.value}`);
      seen.add(key);
      if (m.sign !== undefined && ![1, -1].includes(Number(m.sign))) errors.push('Signo: 1 o -1');
      if (m.factor !== undefined && !(Number(m.factor) > 0)) errors.push('Factor: mayor que 0');
      if (!(MEMBER_SELECTORS as readonly string[]).includes(m.selector)) { errors.push(`Selector inválido: ${m.selector}`); continue; }
      if (m.selector === 'CONCEPTO') {
        const c = conceptBy.get(m.value);
        if (!c) { errors.push(`Concepto inexistente: ${m.value}`); continue; }
        if (!c.isActive) errors.push(`El concepto ${m.value} está inactivo`);
        if (c.isLibraryModel) errors.push(`${m.value} es un modelo de la biblioteca de formatos (no productivo)`);
        if (a.laborRegimeId && c.laborRegimeIds.length && !c.laborRegimeIds.includes(a.laborRegimeId)) errors.push(`El concepto ${m.value} no aplica al régimen laboral del acumulador`);
        if (stage === 'PRE') {
          if (m.include === false) errors.push(`Etapa PRE: ${m.value} — la composición PRE es por conceptos explícitos; quite el concepto en vez de excluirlo`);
          if (c.code !== 'SUELDO_BASE' && isLegalConcept(c)) errors.push(`Etapa PRE: ${m.value} es un concepto legal calculado después de las fórmulas PRE (solo SUELDO_BASE está disponible); use la etapa POST`);
          const st = configurableStages.get(c.code);
          if (st?.has('POST') && !st.has('PRE')) errors.push(`Etapa PRE: ${m.value} se calcula en la etapa POST, después de las fórmulas PRE`);
        }
      } else if (m.selector === 'MARCA') {
        if (!(MEMBER_FLAGS as readonly string[]).includes(m.value)) errors.push(`Marca inválida: ${m.value} (${MEMBER_FLAGS.join(', ')})`);
      } else if (m.selector === 'TIPO') {
        if (!(MEMBER_TYPES as readonly string[]).includes(m.value)) errors.push(`Tipo inválido: ${m.value} (${MEMBER_TYPES.join(', ')})`);
      } else if (m.selector === 'CUADRANTE') {
        if (!(QUADRANTS as readonly string[]).includes(m.value)) errors.push(`Cuadrante inválido: ${m.value} (${QUADRANTS.join(', ')})`);
      } else if (m.selector === 'ACUMULADOR') {
        const ref = accBy.get(m.value);
        if (!ref) { errors.push(`Acumulador inexistente o de otra empresa: ${m.value}`); continue; }
        if (m.include === false) errors.push('Un acumulador miembro solo se suma o resta (signo), no se excluye');
        if (ref.code === a.code) errors.push(`${a.code} no puede incluirse a sí mismo`);
        const rank = (s: string) => ACCUMULATOR_STAGES.indexOf(s as (typeof ACCUMULATOR_STAGES)[number]);
        const refStage = ref.kind === 'SISTEMA' ? (POST_SOURCES.has((await this.sourceOf(ref.code)) ?? '') ? 'POST' : 'FINAL') : ref.stage;
        if (rank(refStage) > rank(stage)) errors.push(`${m.value} se resuelve en la etapa ${refStage}, después de la etapa ${stage} de este acumulador`);
      }
    }
    if (a.kind === 'LEGAL') errors.push(...(await this.legalCoherence(a.code, v, catalog)));
    if (stage === 'PRE' && v.members?.some((m) => ['MARCA', 'TIPO', 'CUADRANTE'].includes(m.selector))) errors.push('Etapa PRE: solo conceptos explícitos o acumuladores PRE (las marcas, tipos y cuadrantes dependen de líneas que aún no existen)');
    // Duplicación involuntaria de importes dentro de este acumulador.
    const defs = new Map(accs.filter((x) => x.code !== a.code).map((x) => [x.code, { kind: x.kind, members: x.members }]));
    const dups = duplicateContributions(a.code, (v.members ?? []).map(memberDef), defs, catalog.map((c) => c.facts));
    errors.push(...dups.errors); warnings.push(...dups.warnings);
    // Ciclos concepto ↔ acumulador ↔ fórmula (directos e indirectos), con esta composición.
    const graph: GraphAccumulator[] = [...accs.filter((x) => x.code !== a.code), { id: a.id, code: a.code, kind: a.kind as AccumulatorDef['kind'], legalEntityId: a.legalEntityId, stage, members: (v.members ?? []).map(memberDef) }];
    const cycle = dependencyCycle(buildEdges(graph, formulas, catalog), [`A:${a.code}`]);
    if (cycle) errors.push(`Dependencia circular: ${cycle.map((n) => n.slice(2)).join(' → ')} (un concepto no puede calcularse sobre un acumulador que lo incluye)`);
    return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
  }

  /**
   * ACUM-LEG — un acumulador legal primario es editable (conceptos explícitos que se incorporan o excluyen),
   * pero conserva la exclusividad legal: cada haber activo queda en EXACTAMENTE uno de los cuatro cuadrantes
   * y en el que corresponde a sus propios atributos (imponible y tributable). Para cambiar a un haber de
   * cuadrante se reclasifica el haber (Definición técnica de haberes), que es la fuente de su tratamiento legal.
   */
  private async legalCoherence(code: string, v: VersionInput, catalog: ConceptCatalogRow[]) {
    const errors: string[] = [];
    const own = (Object.entries(LEGAL_PRIMARY) as Array<[Quadrant, string]>).find(([, c]) => c === code)?.[0];
    if (!own) return [`${code} no es uno de los cuatro acumuladores legales primarios`];
    for (const m of v.members ?? []) {
      if (!['CONCEPTO', 'CUADRANTE'].includes(m.selector)) errors.push(`Un acumulador legal se compone por su cuadrante y por conceptos explícitos (no ${m.selector})`);
      if (m.selector === 'CUADRANTE' && m.value !== own) errors.push(`${code} corresponde al cuadrante ${QUADRANT_LABELS[own]}: no incluye ${m.value}`);
      if (Number(m.sign ?? 1) !== 1 || Number(m.factor ?? 1) !== 1) errors.push(`Un acumulador legal suma los haberes por su importe íntegro (signo +, factor 1): ${m.value}`);
      if (m.selector === 'CONCEPTO') {
        const c = catalog.find((x) => x.code === m.value);
        if (!c) continue;
        if (c.facts.type !== 'HABER') errors.push(`${m.value} no es un haber del trabajador: no integra la clasificación legal de haberes`);
        else if (m.include !== false && c.facts.quadrant !== own) errors.push(`${m.value} es «${QUADRANT_LABELS[c.facts.quadrant!]}» según sus atributos: no puede integrar ${code}. Para cambiarlo de cuadrante, reclasifique el haber en Definición técnica de haberes`);
        else if (m.include === false && c.facts.quadrant === own && c.isActive) errors.push(`Exclusividad: ${m.value} es «${QUADRANT_LABELS[own]}» y quedaría sin cuadrante. Un haber se clasifica en exactamente uno; para sacarlo de ${code} reclasifique el haber o desactívelo`);
      }
    }
    // Exclusividad con los otros tres: ningún haber queda en dos cuadrantes (las versiones vivas de los demás).
    const others = (await loadGraphAccumulators(this.prisma, null)).filter((x) => x.kind === 'LEGAL' && x.code !== code);
    const mine = new Map([[code, { kind: 'LEGAL' as const, members: (v.members ?? []).map(memberDef) }]]);
    for (const c of catalog.filter((x) => x.facts.type === 'HABER' && x.isActive)) {
      const n = includesConcept(code, c.facts, mine) + others.reduce((t, o) => t + includesConcept(o.code, c.facts, new Map([[o.code, { kind: o.kind, members: o.members }]])), 0);
      if (n === 0) errors.push(`Exclusividad: el haber ${c.code} quedaría sin cuadrante legal`);
      if (n > 1) errors.push(`Exclusividad: el haber ${c.code} quedaría en ${n} cuadrantes legales`);
    }
    return errors;
  }

  private sourceCache = new Map<string, string | null>();
  private async sourceOf(code: string) {
    if (!this.sourceCache.has(code)) this.sourceCache.set(code, (await this.prisma.payrollAccumulator.findFirst({ where: { code, legalEntityId: null }, select: { source: true } }))?.source ?? null);
    return this.sourceCache.get(code)!;
  }

  private async validate(a: Pick<Acc, 'id' | 'code' | 'kind' | 'legalEntityId' | 'laborRegimeId'>, v: VersionInput) {
    const r = await this.check(a, v);
    if (r.errors.length) throw new BadRequestException(r.errors.join(' · '));
    return r;
  }

  /** Validación sin guardar (botón «Validar» del mantenedor). */
  async preview(id: string, v: VersionInput) {
    const a = await this.get(id);
    return this.check(a, v);
  }

  private memberData(m: MemberInput) {
    return { selector: m.selector, value: m.value, include: m.include !== false, sign: Number(m.sign ?? 1), factor: new Prisma.Decimal(String(m.factor ?? 1)), notes: m.notes ?? null };
  }

  /**
   * Todos los acumuladores que suman conceptos son editables por versiones (LEGAL, CONFIGURABLE y LOCAL). Los del
   * SISTEMA no suman conceptos: proyectan bases y totales que calcula la ruta legal del régimen (topes, impuesto,
   * líquido); editarlos alteraría las bases legales, por eso siguen de solo lectura.
   */
  private assertEditable(a: Acc) {
    if (a.kind === 'SISTEMA') throw new BadRequestException('Un acumulador del sistema proyecta una base o total que calcula la ruta legal del régimen (topes, impuesto, líquido): no suma conceptos ni admite miembros');
  }
  /** Los LEGALES y LOCALES siguen el circuito completo (aprobación por otra persona antes de activar). */
  private needsApproval = (a: Pick<Acc, 'kind'>) => a.kind === 'LOCAL' || a.kind === 'LEGAL';

  private async assertCommonPrivilege(a: Acc) {
    if (!a.legalEntityId) await this.scope?.assertGlobal('Un acumulador configurable común');
  }

  // ── Versiones ──────────────────────────────────────────────────────────────────────────────────────
  async createVersion(id: string, v: VersionInput, user?: string) {
    const a = await this.get(id);
    this.assertEditable(a);
    await this.assertCommonPrivilege(a);
    if (a.versions.some((x) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(x.status))) throw new BadRequestException('Ya existe una versión en preparación (borrador, en validación o aprobada): complétela o recházela antes de crear otra');
    const r = await this.validate(a, v);
    const last = a.versions[0];
    await this.prisma.$transaction(async (tx) => {
      const nv = await tx.payrollAccumulatorVersion.create({
        data: { accumulatorId: id, version: (last?.version ?? 0) + 1, effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, rounding: v.rounding ?? 'NINGUNO', stage: v.stage ?? 'POST', notes: v.notes ?? null, createdBy: user ?? null, members: { create: v.members.map((m) => this.memberData(m)) } },
      });
      await this.audit(tx, id, nv.id, 'VERSION', user, { version: nv.version, effectiveFrom: v.effectiveFrom, stage: nv.stage, rounding: nv.rounding, members: v.members.map(memberDef), warnings: r.warnings });
    });
    return this.get(id);
  }

  async updateVersion(versionId: string, v: VersionInput, user?: string) {
    const cur = await this.prisma.payrollAccumulatorVersion.findUnique({ where: { id: versionId }, include: { accumulator: { include } } });
    if (!cur) throw new NotFoundException('Versión no encontrada');
    const a = await this.get(cur.accumulatorId);
    this.assertEditable(a);
    await this.assertCommonPrivilege(a);
    if (cur.status !== 'DRAFT') throw new BadRequestException('Solo se edita una versión en borrador: cree una versión nueva');
    const r = await this.validate(a, v);
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollAccumulatorMember.deleteMany({ where: { versionId } });
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { effectiveFrom: dateOf(v.effectiveFrom), effectiveTo: v.effectiveTo ? dateOf(v.effectiveTo) : null, rounding: v.rounding ?? 'NINGUNO', stage: v.stage ?? cur.stage, notes: v.notes ?? null, members: { create: v.members.map((m) => this.memberData(m)) } } });
      await this.audit(tx, a.id, versionId, 'EDITAR_BORRADOR', user, { version: cur.version, effectiveFrom: v.effectiveFrom, stage: v.stage ?? cur.stage, members: v.members.map(memberDef), warnings: r.warnings });
    });
    return this.get(a.id);
  }

  private async loadVersion(versionId: string) {
    const v = await this.prisma.payrollAccumulatorVersion.findUnique({ where: { id: versionId }, include: { members: true } });
    if (!v) throw new NotFoundException('Versión no encontrada');
    const a = await this.get(v.accumulatorId);
    return { v, a, input: { effectiveFrom: iso(v.effectiveFrom)!, effectiveTo: iso(v.effectiveTo), rounding: v.rounding, stage: v.stage, members: v.members.map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() })) } as VersionInput };
  }

  /** Enviar a validación: Borrador › Enviada a validación. */
  async submit(versionId: string, user?: string) {
    const { v, a, input } = await this.loadVersion(versionId);
    this.assertEditable(a);
    await this.assertCommonPrivilege(a);
    if (v.status !== 'DRAFT') throw new BadRequestException(`Solo se envía a validación un borrador (estado ${v.status})`);
    await this.validate(a, input);
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { status: 'PENDING_APPROVAL', submittedBy: user ?? null, submittedAt: new Date() } });
      await this.audit(tx, a.id, versionId, 'ENVIAR', user, { version: v.version });
    });
    return this.get(a.id);
  }

  /** Segregación por PERSONA (cuenta, correo o RUN): quien creó o envió la versión no la aprueba ni la rechaza. */
  private async assertSegregation(v: { createdBy: string | null; submittedBy: string | null }, user: string | undefined, what: string) {
    if (!user) throw new ForbiddenException('Operación sin usuario identificado');
    for (const other of [v.createdBy, v.submittedBy].filter((x): x is string => !!x)) {
      const same = this.identity ? await this.identity.same({ email: user }, { email: other }) : other.toLowerCase() === user.toLowerCase();
      if (same) throw new ForbiddenException(`Segregación de funciones: quien preparó o envió esta versión del acumulador no la ${what}`);
    }
  }

  async approve(versionId: string, user?: string) {
    const { v, a, input } = await this.loadVersion(versionId);
    this.assertEditable(a);
    if (v.status !== 'PENDING_APPROVAL') throw new BadRequestException(`Solo se aprueba una versión enviada a validación (estado ${v.status})`);
    await this.assertSegregation(v, user, 'aprueba');
    await this.validate(a, input);
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { status: 'APPROVED', approvedBy: user ?? null, approvedAt: new Date() } });
      await this.audit(tx, a.id, versionId, 'APROBAR', user, { version: v.version });
    });
    return this.get(a.id);
  }

  async reject(versionId: string, reason: string, user?: string) {
    const { v, a } = await this.loadVersion(versionId);
    this.assertEditable(a);
    if (v.status !== 'PENDING_APPROVAL') throw new BadRequestException(`Solo se rechaza una versión enviada a validación (estado ${v.status})`);
    if (!reason?.trim()) throw new BadRequestException('Indique el motivo del rechazo');
    await this.assertSegregation(v, user, 'rechaza');
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { status: 'REJECTED', rejectedBy: user ?? null, rejectedAt: new Date(), rejectionReason: reason.trim().slice(0, 500) } });
      await this.audit(tx, a.id, versionId, 'RECHAZAR', user, { version: v.version, motivo: reason });
    });
    return this.get(a.id);
  }

  /** Último período con nómina cerrada que alcanzaría la fecha (por empresa, o en cualquiera para los comunes). */
  private async assertNotClosedPeriod(day: Date, legalEntityId: string | null, what: string) {
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1;
    const closed = await this.prisma.payrollProcess.findFirst({
      where: { status: 'CLOSED', ...(legalEntityId ? { legalEntityId } : {}), payrollPeriod: { OR: [{ year: { gt: y } }, { year: y, month: { gte: m } }] } },
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], select: { payrollPeriod: { select: { year: true, month: true } } },
    });
    if (closed) throw new BadRequestException(`${what} ${iso(day)} alcanza el período ${closed.payrollPeriod.year}-${String(closed.payrollPeriod.month).padStart(2, '0')}, que tiene una nómina cerrada: use una fecha posterior al último período cerrado (lo ya pagado no se recalcula)`);
  }

  /** Activar: los LOCALES exigen la aprobación previa; los configurables comunes conservan su activación directa. */
  async activate(versionId: string, user?: string) {
    const { v, a, input } = await this.loadVersion(versionId);
    this.assertEditable(a);
    await this.assertCommonPrivilege(a);
    const allowed = this.needsApproval(a) ? ['APPROVED'] : ['DRAFT', 'APPROVED'];
    if (!allowed.includes(v.status)) throw new BadRequestException(this.needsApproval(a) ? `Un acumulador ${a.kind === 'LEGAL' ? 'legal' : 'local'} se activa solo después de aprobado por otra persona (estado ${v.status})` : `Solo se activa una versión en borrador o aprobada (estado ${v.status})`);
    await this.validate(a, input);
    const prev = a.versions.find((x) => x.status === 'ACTIVE');
    if (prev && v.effectiveFrom <= prev.effectiveFrom) throw new BadRequestException(`La vigencia desde (${iso(v.effectiveFrom)}) debe ser posterior a la de la versión activa v${prev.version} (${iso(prev.effectiveFrom)})`);
    await this.assertNotClosedPeriod(v.effectiveFrom, a.legalEntityId, 'La vigencia desde');
    await this.prisma.$transaction(async (tx) => {
      if (prev) {
        const until = new Date(v.effectiveFrom.getTime() - DAY);
        await tx.payrollAccumulatorVersion.update({ where: { id: prev.id }, data: { status: 'INACTIVE', effectiveTo: !prev.effectiveTo || prev.effectiveTo > until ? until : prev.effectiveTo } });
      }
      await tx.payrollAccumulatorVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', activatedBy: user ?? null, activatedAt: new Date() } });
      await this.audit(tx, a.id, versionId, 'ACTIVAR', user, { version: v.version, effectiveFrom: iso(v.effectiveFrom), reemplaza: prev ? { version: prev.version, hasta: iso(new Date(v.effectiveFrom.getTime() - DAY)) } : null });
    });
    return this.get(a.id);
  }

  /** Dependencias vigentes que impiden inactivar: fórmulas que lo leen y acumuladores que lo incluyen. */
  private async liveDependents(a: Acc, after: Date) {
    const token = `${ACCUMULATOR_PREFIX}${a.code}`;
    const formulas = (await loadGraphFormulas(this.prisma, a.legalEntityId)).filter((f) => f.texts.some((t) => new RegExp(`\\b${token}\\b`).test(t)) && f.status !== 'DRAFT' && (!f.effectiveTo || f.effectiveTo > after));
    const accs = (await loadGraphAccumulators(this.prisma, a.legalEntityId)).filter((x) => x.code !== a.code && x.members.some((m) => m.selector === 'ACUMULADOR' && m.value === a.code));
    return { formulas, accumulators: accs };
  }

  /** Inactivar con fecha efectiva: la versión activa rige hasta esa fecha (la historia se conserva). */
  async inactivate(id: string, dto: { effectiveTo: string; reason: string }, user?: string) {
    const a = await this.get(id);
    this.assertEditable(a);
    if (a.kind === 'LEGAL') throw new BadRequestException('Un acumulador legal primario es obligatorio: no se inactiva (su composición se ajusta con versiones nuevas)');
    await this.assertCommonPrivilege(a);
    if (!dto.reason?.trim()) throw new BadRequestException('Indique el motivo de la inactivación');
    const active = a.versions.find((x) => x.status === 'ACTIVE');
    if (!active) throw new BadRequestException('El acumulador no tiene una versión activa');
    if (a.versions.some((x) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(x.status))) throw new BadRequestException('Hay una versión en preparación: recházela o complétela antes de inactivar');
    const to = dateOf(dto.effectiveTo);
    if (to < active.effectiveFrom) throw new BadRequestException(`La fecha de término es anterior a la vigencia de la versión activa (${iso(active.effectiveFrom)})`);
    await this.assertNotClosedPeriod(new Date(to.getTime() + DAY), a.legalEntityId, 'El término de vigencia (día siguiente)');
    const deps = await this.liveDependents(a, to);
    if (deps.formulas.length || deps.accumulators.length) {
      throw new BadRequestException(`Dependencias vigentes sin resolver: ${[...deps.formulas.map((f) => `fórmula ${f.conceptCode} (${f.status})`), ...deps.accumulators.map((x) => `acumulador ${x.code}`)].join(', ')}. Modifíquelas o inactívelas antes`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.payrollAccumulatorVersion.update({ where: { id: active.id }, data: { status: 'INACTIVE', effectiveTo: to, inactivatedBy: user ?? null, inactivatedAt: new Date(), inactivationReason: dto.reason.trim().slice(0, 500) } });
      await this.audit(tx, a.id, active.id, 'INACTIVAR', user, { version: active.version, hasta: dto.effectiveTo, motivo: dto.reason });
    });
    return this.get(a.id);
  }

  /**
   * Asocia un concepto a un acumulador configurable o local: versión nueva (borrador) con los miembros vigentes
   * más el concepto. Solo un configurable común se activa en el mismo paso; un local sigue su circuito.
   */
  async associateConcept(id: string, dto: { conceptCode: string; effectiveFrom: string; sign?: number; factor?: number; activate?: boolean }, user?: string) {
    const a = await this.get(id);
    if (a.kind === 'SISTEMA') throw new BadRequestException('Los acumuladores del sistema se alimentan por las reglas legales del régimen');
    if (dto.activate && this.needsApproval(a)) throw new BadRequestException('Este acumulador se activa después de su validación y aprobación por otra persona');
    const base = a.versions.find((x) => x.status === 'ACTIVE') ?? a.versions[0];
    const draft = a.versions.find((x) => x.status === 'DRAFT');
    const src = draft ?? base;
    const members: MemberInput[] = (src?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString(), notes: m.notes }));
    if (members.some((m) => m.selector === 'CONCEPTO' && m.value === dto.conceptCode && m.include !== false)) throw new BadRequestException(`${dto.conceptCode} ya es miembro de ${a.code}`);
    members.push({ selector: 'CONCEPTO', value: dto.conceptCode, include: true, sign: dto.sign ?? 1, factor: dto.factor ?? 1, notes: 'Asociado desde el concepto' });
    const updated = draft ? await this.updateVersion(draft.id, { effectiveFrom: dto.effectiveFrom, rounding: draft.rounding, stage: draft.stage, members }, user) : await this.createVersion(id, { effectiveFrom: dto.effectiveFrom, rounding: base?.rounding ?? 'NINGUNO', stage: base?.stage ?? 'POST', members }, user);
    if (dto.activate) return this.activate(updated.versions.find((x) => x.status === 'DRAFT')!.id, user);
    return updated;
  }

  // ── Dependencias, simulación e impacto ─────────────────────────────────────────────────────────────
  /** Dependencias de cada acumulador visible: conceptos que lo alimentan, acumuladores miembros y fórmulas que lo leen. */
  async dependencies() {
    const list = await this.list();
    const catalog = (await loadConceptCatalog(this.prisma)).filter((c) => c.isActive);
    const scopes = [...new Set(list.map((a) => a.legalEntityId))];
    const byScope = new Map<string | null, { accs: GraphAccumulator[]; formulas: Awaited<ReturnType<typeof loadGraphFormulas>> }>();
    for (const s of scopes) byScope.set(s, { accs: await loadGraphAccumulators(this.prisma, s), formulas: await loadGraphFormulas(this.prisma, s) });
    const common = byScope.get(null) ?? { accs: await loadGraphAccumulators(this.prisma, null), formulas: await loadGraphFormulas(this.prisma, null) };
    return list.map((a) => {
      const g = byScope.get(a.legalEntityId) ?? common;
      const live = g.accs.find((x) => x.code === a.code);
      const active = a.versions.find((v) => v.status === 'ACTIVE');
      const members = (active?.members ?? live?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() }));
      const defs = new Map(g.accs.map((x) => [x.code, { kind: x.kind, members: x.code === a.code ? members : x.members }]));
      const feeds = a.kind === 'SISTEMA' ? [] : catalog.filter((c) => includesConcept(a.code, c.facts, defs) > 0).map((c) => c.code);
      const token = new RegExp(`\\b${ACCUMULATOR_PREFIX}${a.code}\\b`);
      // Fórmulas que lo leen: comunes (todas las empresas) o, si es local, solo las de su empresa.
      const readers = g.formulas.filter((f) => f.texts.some((t) => token.test(t)) && (!a.legalEntityId || f.legalEntityId === a.legalEntityId)).map((f) => ({ concept: f.conceptCode, formulaId: f.id, status: f.status, stage: f.stage }));
      return { code: a.code, id: a.id, kind: a.kind, source: a.source, legalEntityId: a.legalEntityId, stage: active?.stage ?? live?.stage ?? null, feeds, dependsOn: members.filter((m) => m.selector === 'ACUMULADOR').map((m) => m.value), readers };
    });
  }

  /**
   * Simulación de una versión (no escribe nada en nóminas): sobre importes sintéticos o sobre las líneas de una
   * liquidación existente (solo lectura). Devuelve el resultado, conceptos incorporados y excluidos, fórmulas
   * que lo leen (con el resultado de evaluarlas cuando solo dependen del acumulador), dependencias directas e
   * indirectas, diferencias con la versión anterior y procesos potencialmente afectados.
   */
  async simulate(versionId: string, dto: { lines?: Array<{ conceptCode: string; amount: number | string; contractId?: string | null }>; payrollResultId?: string; members?: MemberInput[]; stage?: string; rounding?: string }, user?: string) {
    const { v, a, input } = await this.loadVersion(versionId);
    const members = dto.members ?? input.members;
    const catalog = await loadConceptCatalog(this.prisma);
    const conceptBy = new Map(catalog.map((c) => [c.code, c]));
    let lines: OutLine[] = [];
    const values = new Map<string, Prisma.Decimal>();
    let source: Record<string, unknown> = { kind: 'SINTETICO' };
    let entity = a.legalEntityId;
    if (dto.payrollResultId) {
      const r = await this.prisma.payrollResult.findUnique({ where: { id: dto.payrollResultId }, include: { details: { include: { concept: { select: { type: true } } } }, process: { select: { legalEntityId: true, laborRegimeId: true } } } });
      if (!r) throw new NotFoundException('Liquidación no encontrada');
      if (r.process?.legalEntityId) await this.scope?.assert([r.process.legalEntityId]);
      if (a.legalEntityId && r.process?.legalEntityId !== a.legalEntityId) throw new ForbiddenException('La liquidación es de otra empresa: un acumulador local solo se simula con liquidaciones de su empresa');
      entity = r.process?.legalEntityId ?? entity;
      lines = r.details.map((d) => ({ conceptCode: d.conceptCode, amount: new Dec(d.amount.toString()), contractId: d.contractId, origin: 'SYSTEM_CALCULATION', pensionable: d.pensionable, healthTaxable: d.healthTaxable, unemploymentTaxable: d.unemploymentTaxable, incomeTaxable: d.incomeTaxable, employerCost: d.employerCost, informative: d.informative, _earning: d.concept.type === 'EARNING' } as OutLine & { _earning: boolean }));
      values.set('IMPONIBLE_TOPADO', new Dec(r.totalPensionable.toString())); values.set('BASE_TRIBUTABLE', new Dec(r.totalTaxable.toString())); values.set('SALUD_BASE', new Dec(r.totalHealthBase.toString()));
      source = { kind: 'LIQUIDACION', payrollResultId: r.id, payrollPeriodId: r.payrollPeriodId };
    } else {
      for (const l of dto.lines ?? []) {
        const c = conceptBy.get(l.conceptCode);
        if (!c) throw new BadRequestException(`Concepto inexistente: ${l.conceptCode}`);
        const f = c.facts;
        lines.push({ conceptCode: c.code, amount: new Dec(String(l.amount)), contractId: l.contractId ?? 'SIM', origin: 'SYSTEM_CALCULATION', pensionable: f.flags.has('IMPONIBLE'), healthTaxable: f.flags.has('SALUD'), unemploymentTaxable: f.flags.has('AFC'), incomeTaxable: f.flags.has('TRIBUTABLE'), employerCost: f.type === 'APORTE', _earning: f.type === 'HABER' } as OutLine & { _earning: boolean });
      }
    }
    const earningCodes = new Set(lines.filter((l) => (l as OutLine & { _earning?: boolean })._earning && !l.employerCost).map((l) => l.conceptCode));
    const accs = await loadGraphAccumulators(this.prisma, entity);
    const defs: AccumulatorDef[] = accs.map((x) => ({ code: x.code, name: x.code, kind: x.kind, category: '', source: null, versionId: x.id, version: 0, rounding: 'NINGUNO', members: x.members, stage: x.stage as AccumulatorDef['stage'] }));
    for (const d of defs.filter((x) => x.kind === 'SISTEMA')) d.source = await this.sourceOf(d.code);
    const self: AccumulatorDef = { code: a.code, name: a.name, kind: a.kind as AccumulatorDef['kind'], category: a.category, source: a.source, versionId: v.id, version: v.version, rounding: dto.rounding ?? v.rounding, members: members.map(memberDef), stage: (dto.stage ?? v.stage) as AccumulatorDef['stage'] };
    const all = [...defs.filter((x) => x.code !== a.code), self];
    const computed = computeAccumulators(all, { lines, earningCodes, values, totals: null, stage: 'FINAL' });
    const value = computed.values.get(a.code)!;
    const used = new Set(((value.detail.lines as Array<{ conceptCode: string }>) ?? []).map((x) => x.conceptCode));
    const excludedBy = (l: OutLine) => {
      const facts = { code: l.conceptCode, ...this.facts(l, earningCodes) };
      return self.members.find((m) => !m.include && m.selector !== 'ACUMULADOR' && this.matches(m, facts)) ?? null;
    };
    const excluded = lines.filter((l) => !used.has(l.conceptCode) && !l.informative && excludedBy(l)).map((l) => ({ conceptCode: l.conceptCode, amount: l.amount.toString(), member: `${excludedBy(l)!.selector}:${excludedBy(l)!.value}` }));
    const notSelected = lines.filter((l) => !used.has(l.conceptCode) && !l.informative && !excludedBy(l)).map((l) => ({ conceptCode: l.conceptCode, amount: l.amount.toString() }));
    const impact = await this.impact(a, v.id, members, (dto.stage ?? v.stage), value.value);
    await this.audit(this.prisma, a.id, v.id, 'SIMULAR', user, { source, value: value.value?.toString() ?? null });
    return {
      accumulator: { code: a.code, kind: a.kind, version: v.version, status: v.status, stage: self.stage, rounding: self.rounding }, source,
      value: value.value?.toString() ?? null, reason: value.detail.reason ?? null,
      included: value.detail.lines ?? [], nested: value.detail.accumulators ?? [], excluded, notSelected,
      composition: members.map((m) => ({ ...memberDef(m), label: m.selector === 'CUADRANTE' ? QUADRANT_LABELS[m.value as keyof typeof QUADRANT_LABELS] ?? m.value : m.selector === 'CONCEPTO' ? conceptBy.get(m.value)?.name ?? m.value : m.value })),
      ...impact,
      note: 'Simulación: no se escriben liquidaciones ni resultados.',
    };
  }

  private facts(l: OutLine, earningCodes: Set<string>) {
    const type = l.employerCost ? 'APORTE' : earningCodes.has(l.conceptCode) ? 'HABER' : 'DESCUENTO';
    const flags = new Set<string>();
    if (type === 'HABER') { if (l.pensionable) flags.add('IMPONIBLE'); if (l.healthTaxable) flags.add('SALUD'); if (l.unemploymentTaxable) flags.add('AFC'); if (l.incomeTaxable) flags.add('TRIBUTABLE'); }
    if (type === 'DESCUENTO' && LEGAL_DEDUCTIONS.has(l.conceptCode)) flags.add('LEGAL');
    return { type, flags, quadrant: type === 'HABER' ? (l.pensionable ? (l.incomeTaxable ? 'IMP_TRIB' : 'IMP_NO_TRIB') : l.incomeTaxable ? 'NO_IMP_TRIB' : 'NO_IMP_NO_TRIB') as (typeof QUADRANTS)[number] : null };
  }
  private matches(m: AccumulatorMemberDef, f: { code: string; type: string; flags: Set<string>; quadrant: string | null }) {
    if (m.selector === 'CONCEPTO') return m.value === f.code;
    if (m.selector === 'MARCA') return f.flags.has(m.value);
    if (m.selector === 'TIPO') return m.value === f.type;
    if (m.selector === 'CUADRANTE') return m.value === f.quadrant;
    return false;
  }

  /** Análisis de impacto de una versión (sin efectos). */
  private async impact(a: Acc, versionId: string, members: MemberInput[], stage: string, value: Prisma.Decimal | null) {
    const [catalog, accs, formulas] = await Promise.all([loadConceptCatalog(this.prisma), loadGraphAccumulators(this.prisma, a.legalEntityId), loadGraphFormulas(this.prisma, a.legalEntityId)]);
    const graph = [...accs.filter((x) => x.code !== a.code), { id: a.id, code: a.code, kind: a.kind as AccumulatorDef['kind'], legalEntityId: a.legalEntityId, stage, members: members.map(memberDef) }];
    const edges = buildEdges(graph, formulas, catalog);
    const r = reach(edges, `A:${a.code}`);
    const token = `${ACCUMULATOR_PREFIX}${a.code}`;
    const readers = formulas.filter((f) => f.texts.some((t) => new RegExp(`\\b${token}\\b`).test(t)) && (!a.legalEntityId || f.legalEntityId === a.legalEntityId)).map((f) => {
      let simulated: string | null = null, note: string | null = null;
      try { if (value) simulated = evaluateFormulaDecimal(f.texts[0], { variables: { [token]: value } }).toString(); } catch (e) { note = `requiere otras variables (${(e as Error).message.slice(0, 120)})`; }
      return { concept: f.conceptCode, formulaId: f.id, status: f.status, stage: f.stage, expression: f.texts[0], simulated, note };
    });
    const v = a.versions.find((x) => x.id === versionId);
    const prev = a.versions.filter((x) => x.version < (v?.version ?? Infinity) && ['ACTIVE', 'INACTIVE'].includes(x.status)).sort((x, y) => y.version - x.version)[0];
    const key = (m: { selector: string; value: string; include: boolean }) => `${m.include ? '+' : '−'}${m.selector}:${m.value}`;
    const now = members.map(memberDef), before = (prev?.members ?? []).map((m) => ({ selector: m.selector, value: m.value, include: m.include, sign: m.sign, factor: m.factor.toString() }));
    const diff = {
      previous: prev ? { version: prev.version, status: prev.status, stage: prev.stage, rounding: prev.rounding } : null,
      added: now.filter((m) => !before.some((b) => key(b) === key(m))).map(key),
      removed: before.filter((b) => !now.some((m) => key(b) === key(m))).map(key),
      changed: now.filter((m) => before.some((b) => key(b) === key(m) && (b.sign !== m.sign || Number(b.factor) !== Number(m.factor)))).map((m) => { const b = before.find((x) => key(x) === key(m))!; return `${key(m)}: signo ${b.sign}→${m.sign}, factor ${Number(b.factor)}→${Number(m.factor)}`; }),
      stageChanged: prev && prev.stage !== stage ? `${prev.stage} → ${stage}` : null,
    };
    const from = v?.effectiveFrom ?? new Date();
    const processes = await this.prisma.payrollProcess.findMany({
      where: { ...(a.legalEntityId ? { legalEntityId: a.legalEntityId } : {}), payrollPeriod: { OR: [{ year: { gt: from.getUTCFullYear() } }, { year: from.getUTCFullYear(), month: { gte: from.getUTCMonth() + 1 } }] } },
      select: { id: true, status: true, type: true, legalEntityId: true, payrollPeriod: { select: { year: true, month: true } } }, orderBy: [{ payrollPeriod: { year: 'asc' } }, { payrollPeriod: { month: 'asc' } }],
    });
    return {
      readers,
      dependencies: { direct: { accumulators: now.filter((m) => m.selector === 'ACUMULADOR').map((m) => m.value), concepts: [...(edges.get(`A:${a.code}`) ?? [])].filter((n) => n.startsWith('C:')).map((n) => n.slice(2)) }, indirect: r.downstream, dependents: r.upstream },
      diff,
      processes: processes.map((p) => ({ id: p.id, period: `${p.payrollPeriod.year}-${String(p.payrollPeriod.month).padStart(2, '0')}`, type: p.type, status: p.status, affected: p.status !== 'CLOSED' })),
    };
  }
}
