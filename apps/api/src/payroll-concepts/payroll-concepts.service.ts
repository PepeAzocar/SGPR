import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { lreClassificationIssues } from './concept-lre.js';
import type { Prisma } from '../generated/prisma/client.js';
import { recordMaintainerAudit } from '../common/maintainer-audit/maintainer-audit.js';
import { isLegalConcept } from '../payroll-engine/configurable-formulas.js';
import { validateDefinition, type AdjustmentDef, type ConditionDef, type CoverageDef } from '../payroll-formulas/formula-validation.js';
import { duplicateErrors, normalizeCode, normalizeName, sourceVersion } from './concept-duplicate.js';
import { DuplicatePayrollConceptDto } from './dto/duplicate-payroll-concept.dto.js';
import { ENGINE_CONFIGURABLE_CODES, SYSTEM_CONCEPT_CODES } from '../payroll-run/system-concepts.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePayrollConceptDto } from './dto/create-payroll-concept.dto.js';
import { UpdatePayrollConceptDto } from './dto/update-payroll-concept.dto.js';

const include = { laborRegimes: { include: { laborRegime: true } } };

@Injectable()
export class PayrollConceptsService {
  constructor(private prisma: PrismaService) {}

  /** Campos de un concepto legal que el operador no modifica: los define el algoritmo legal. */
  private static readonly LEGAL_LOCKED = ['code', 'type', 'category', 'isSystem', 'isActive', 'calculationMode', 'pensionTaxable', 'healthTaxable', 'afcTaxable', 'incomeTaxable', 'isEmployerContribution', 'laborRegimeIds'];

  private async assertCoherent(dto: Partial<CreatePayrollConceptDto>) {
    if (dto.isEmployerContribution && dto.type && dto.type !== 'DEDUCTION') throw new BadRequestException('Un aporte institucional se registra como descuento de cargo del empleador (no afecta el líquido)');
    if (dto.dataClassCode && !(await this.prisma.payrollDataClass.findUnique({ where: { code: dto.dataClassCode } }))) throw new BadRequestException(`Clase de Datos ${dto.dataClassCode} inexistente`);
  }

  /** LM-3: la periodicidad de un haber imponible define si integra la base de los subsidios (DFL 44, art. 10). */
  private assertPeriodicity(type: string | undefined, category: string | undefined, periodicity: string | null | undefined) {
    if (type === 'EARNING' && category === 'TAXABLE' && !periodicity) throw new BadRequestException('Defina la periodicidad del haber imponible: determina si integra la base de cálculo de subsidios (mensual) o se excluye como ocasional o de período superior a un mes (DFL 44, art. 10)');
  }

  /** CT-02: el código LRE propuesto debe ser coherente con la clasificación del propio concepto. */
  private assertLre(c: Partial<CreatePayrollConceptDto> & { lreProposedCode?: number | null }) {
    // Semana corrida (art. 45): solo remuneraciones (haberes imponibles); nunca un reembolso, descuento o aporte.
    if (c.weeklyRestBase && (c.type !== 'EARNING' || !c.pensionTaxable || c.isEmployerContribution)) throw new BadRequestException(`${c.code ?? 'El concepto'}: solo un haber remuneracional (imponible) puede integrar la base de la semana corrida`);
    const issues = lreClassificationIssues({ code: c.code, type: String(c.type ?? 'EARNING'), pensionTaxable: c.pensionTaxable, incomeTaxable: c.incomeTaxable, isEmployerContribution: c.isEmployerContribution }, c.lreProposedCode);
    if (issues.length) throw new BadRequestException(issues.join(' · '));
  }

  async create(dto: CreatePayrollConceptDto, actingUserEmail: string) {
    if (dto.isSystem || (SYSTEM_CONCEPT_CODES as readonly string[]).includes(dto.code)) throw new BadRequestException(`${dto.code} es un concepto legal del sistema: lo crea y calcula el motor`);
    await this.assertCoherent(dto);
    this.assertPeriodicity(dto.type, dto.category, dto.periodicity);
    this.assertLre(dto);
    const { laborRegimeIds = [], effectiveFrom, effectiveTo, ...data } = dto;
    return this.prisma.payrollConcept.create({
      data: {
        ...data,
        createdBy: actingUserEmail,
        updatedBy: actingUserEmail,
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : undefined,
        effectiveTo: effectiveTo ? new Date(effectiveTo) : undefined,
        laborRegimes: { create: laborRegimeIds.map((laborRegimeId) => ({ laborRegimeId })) },
      },
      include,
    });
  }

  findAll() {
    return this.prisma.payrollConcept.findMany({ include, orderBy: { code: 'asc' } });
  }

  async findOne(id: string) {
    const concept = await this.prisma.payrollConcept.findUnique({ where: { id }, include });
    if (!concept) throw new NotFoundException('Concepto de remuneración no encontrado');
    return concept;
  }

  async update(id: string, dto: UpdatePayrollConceptDto, actingUserEmail: string) {
    const current = await this.findOne(id);
    if (current.isSystem || (SYSTEM_CONCEPT_CODES as readonly string[]).includes(current.code)) {
      const locked = PayrollConceptsService.LEGAL_LOCKED.filter((k) => (dto as Record<string, unknown>)[k] !== undefined && (dto as Record<string, unknown>)[k] !== (current as Record<string, unknown>)[k]);
      if (locked.length) throw new BadRequestException(`${current.code} es un concepto legal: su naturaleza, clasificación y cálculo los define el algoritmo legal (${locked.join(', ')})`);
    }
    // CT-HAB-01: la identidad y la clasificación legal de un modelo de la biblioteca están protegidas.
    if (current.isLibraryModel) {
      const locked = [...PayrollConceptsService.LEGAL_LOCKED, 'calcFamily', 'calcFormat'].filter((k) => k !== 'isActive' && (dto as Record<string, unknown>)[k] !== undefined && JSON.stringify((dto as Record<string, unknown>)[k]) !== JSON.stringify((current as Record<string, unknown>)[k]));
      if (locked.length) throw new BadRequestException(`${current.code} es un modelo de la biblioteca de formatos: su identidad y clasificación están protegidas (${locked.join(', ')}). Use «Duplicar concepto»`);
    }
    await this.assertCoherent({ ...current, ...dto } as Partial<CreatePayrollConceptDto>);
    this.assertLre({ ...current, ...dto } as Partial<CreatePayrollConceptDto>);
    if (dto.periodicity !== undefined) this.assertPeriodicity(dto.type ?? current.type, dto.category ?? current.category, dto.periodicity);
    const { laborRegimeIds, effectiveFrom, effectiveTo, ...data } = dto;
    // LM-7: cambiar el tratamiento previsional o tributario anula su validación documentada.
    const treatmentChanged = (['pensionTaxable', 'healthTaxable', 'afcTaxable', 'incomeTaxable', 'category'] as const).some((k) => dto[k] !== undefined && dto[k] !== current[k]);
    return this.prisma.$transaction(async (tx) => {
      if (laborRegimeIds) {
        await tx.payrollConceptLaborRegime.deleteMany({ where: { conceptId: id } });
      }
      return tx.payrollConcept.update({
        where: { id },
        data: {
          ...data,
          ...(treatmentChanged ? { treatmentValidatedAt: null, treatmentValidatedBy: null, treatmentValidationRef: null } : {}),
          updatedBy: actingUserEmail,
          ...(effectiveFrom !== undefined ? { effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : null } : {}),
          ...(effectiveTo !== undefined ? { effectiveTo: effectiveTo ? new Date(effectiveTo) : null } : {}),
          ...(laborRegimeIds ? { laborRegimes: { create: laborRegimeIds.map((laborRegimeId) => ({ laborRegimeId })) } } : {}),
        },
        include,
      });
    });
  }

  /**
   * LM-7: validación documentada del tratamiento previsional y tributario de un concepto configurable que
   * genera el motor (sin ella el motor no lo aplica automáticamente y la liquidación queda bloqueada).
   */
  async validateTreatment(id: string, reference: string, actingUserEmail: string) {
    const current = await this.findOne(id);
    if (!(ENGINE_CONFIGURABLE_CODES as readonly string[]).includes(current.code)) throw new BadRequestException(`${current.code} no es un concepto configurable del motor: su tratamiento lo define la norma o el mantenedor`);
    if (!reference?.trim() || reference.trim().length < 5) throw new BadRequestException('Indique el respaldo de la validación (dictamen, oficio o informe; mínimo 5 caracteres)');
    return this.prisma.payrollConcept.update({ where: { id }, data: { treatmentValidatedAt: new Date(), treatmentValidatedBy: actingUserEmail, treatmentValidationRef: reference.trim().slice(0, 300), updatedBy: actingUserEmail }, include });
  }

  /**
   * CT-HAB-01 · «Duplicar concepto»: copia la configuración y una versión de fórmula de un concepto configurable
   * (por ejemplo, un modelo F01–F10) como un concepto NUEVO con código propio. La copia nace con su versión 1 en
   * BORRADOR (no entra al cálculo hasta probarla, aprobarla y activarla). No copia resultados, pagos, novedades,
   * simulaciones, historiales, presupuesto ni validaciones. La clasificación legal se copia tal cual (protegida).
   */
  async duplicate(id: string, dto: DuplicatePayrollConceptDto, actingUserEmail: string) {
    const source = await this.prisma.payrollConcept.findUnique({ where: { id }, include: { laborRegimes: true, formulas: { orderBy: { version: 'desc' } } } });
    if (!source) throw new NotFoundException('Concepto de origen no encontrado');
    const all = await this.prisma.payrollConcept.findMany({ select: { code: true, name: true } });
    const existing = { codes: new Set(all.map((c) => c.code.toUpperCase())), names: new Set(all.map((c) => normalizeName(c.name))) };
    const errors = duplicateErrors({ ...source, legal: isLegalConcept(source) }, dto, existing, new Set<string>(SYSTEM_CONCEPT_CODES));
    if (errors.length) throw new BadRequestException(errors.join(' · '));
    const f = source.formulas.find((x) => x.version === sourceVersion({ ...source, legal: false }, dto.formulaVersion)!.version)!;
    const adjustment = (f.adjustment && dto.adjustmentAmount != null ? { ...(f.adjustment as object), amount: dto.adjustmentAmount } : f.adjustment) as AdjustmentDef | null;
    const conditions = (dto.conditions ?? f.conditions ?? []) as ConditionDef[];
    const coverage = (dto.coverage ?? f.coverage ?? null) as CoverageDef | null;
    // Misma validación que al guardar una fórmula (funciones, variables, cobertura, dependencias). El concepto de origen
    // tiene la misma naturaleza y clasificación que la copia.
    const check = await validateDefinition(this.prisma, { conceptId: source.id, formulaExpression: f.formulaExpression, condition: f.condition, conditions, coverage, adjustment, rounding: f.rounding, dependsOn: f.dependsOn, proportional: f.proportional, targetGroupId: f.targetGroupId, segmentation: f.segmentation, stage: f.stage });
    if (check.errors.length) throw new BadRequestException(check.errors.join(' · '));
    const from = new Date(`${dto.effectiveFrom}T00:00:00.000Z`);
    const to = dto.effectiveTo ? new Date(`${dto.effectiveTo}T00:00:00.000Z`) : null;
    const code = normalizeCode(dto.code);
    // Sin vigencias retroactivas sobre períodos con nómina cerrada (lo pagado se corrige con una nómina de corrección).
    const closed = await this.prisma.payrollProcess.findFirst({ where: { status: 'CLOSED', payrollPeriod: { OR: [{ year: { gt: from.getUTCFullYear() } }, { year: from.getUTCFullYear(), month: { gte: from.getUTCMonth() + 1 } }] } }, select: { payrollPeriod: { select: { year: true, month: true } } } });
    if (closed) throw new BadRequestException(`La vigencia desde ${dto.effectiveFrom} alcanza el período ${closed.payrollPeriod.year}-${String(closed.payrollPeriod.month).padStart(2, '0')}, con nómina cerrada: use una vigencia posterior`);
    return this.prisma.$transaction(async (tx) => {
      const concept = await tx.payrollConcept.create({
        data: {
          code, name: dto.name.trim(), description: dto.description?.trim() || source.description, type: source.type, category: source.category, dataClassCode: source.dataClassCode,
          inputMode: source.inputMode, calculationMode: source.calculationMode, allowsManualInput: source.allowsManualInput, allowsInstallments: source.allowsInstallments, requiresValidity: source.requiresValidity,
          pensionTaxable: source.pensionTaxable, healthTaxable: source.healthTaxable, afcTaxable: source.afcTaxable, incomeTaxable: source.incomeTaxable, isEmployerContribution: source.isEmployerContribution,
          debitAccount: source.debitAccount, creditAccount: source.creditAccount, clearingAccount: source.clearingAccount, requiresCostCenter: source.requiresCostCenter,
          periodicity: source.periodicity, benefitOrigin: source.benefitOrigin, legalInstrument: source.legalInstrument, responsible: source.responsible, fundingSource: source.fundingSource,
          calcFamily: source.calcFamily, calcFormat: source.calcFormat, requiresDocument: source.requiresDocument, isLibraryModel: false, lreProposedCode: source.lreProposedCode, weeklyRestBase: source.weeklyRestBase,
          duplicatedFromId: source.id, duplicatedFromVersion: f.version, effectiveFrom: from, effectiveTo: to, isActive: true, createdBy: actingUserEmail, updatedBy: actingUserEmail,
          laborRegimes: { create: source.laborRegimes.filter((r) => r.isActive).map((r) => ({ laborRegimeId: r.laborRegimeId, effectiveFrom: from, effectiveTo: to })) },
        },
        include,
      });
      const formula = await tx.payrollFormula.create({
        data: {
          conceptId: concept.id, version: 1, status: 'DRAFT', formulaExpression: f.formulaExpression, condition: f.condition, conditions: conditions as unknown as Prisma.InputJsonValue,
          coverage: (coverage ?? undefined) as Prisma.InputJsonValue | undefined, adjustment: (adjustment ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
          rounding: f.rounding, dependsOn: f.dependsOn, proportional: f.proportional, segmentation: f.segmentation, stage: f.stage, sequenceStepCode: f.sequenceStepCode,
          laborRegimeId: f.laborRegimeId, legalEntityId: f.legalEntityId, priority: f.priority, targetGroupId: f.targetGroupId,
          effectiveFrom: from, effectiveTo: to, notes: (dto.notes?.trim() || `Duplicado de ${source.code} v${f.version}`).slice(0, 500), createdBy: actingUserEmail,
        },
      });
      await recordMaintainerAudit(tx, { entity: 'PayrollConcept', entityId: concept.id, action: 'DUPLICADO', before: { origen: source.code, version: f.version }, after: { code, name: concept.name, formulaId: formula.id, vigencia: [dto.effectiveFrom, dto.effectiveTo ?? null], montoBase: adjustment ?? null }, performedBy: actingUserEmail });
      return { concept, formula, next: 'La copia quedó con su versión 1 en BORRADOR. Pruébela («Testear» y simulación con datos ficticios) y luego envíela a prueba y aprobación antes de activarla.' };
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    return this.prisma.payrollConcept.update({ where: { id }, data: { isActive: false } });
  }
}
