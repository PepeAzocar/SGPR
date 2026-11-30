import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { IdentityService } from '../common/identity/identity.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePayrollFormulaDto } from './dto/create-payroll-formula.dto.js';
import { UpdatePayrollFormulaDto } from './dto/update-payroll-formula.dto.js';
import { EvaluateFormulaDto } from './dto/evaluate-formula.dto.js';
import { evaluateFormula, extractVariables, FormulaError, parseFormula } from './formula-engine.js';
import { isLegalConcept, isProrated, type Segmentation } from '../payroll-engine/configurable-formulas.js';
import { validateDefinition, validateExpressions, type AdjustmentDef, type ConditionDef, type CoverageDef } from './formula-validation.js';
import type { Prisma } from '../generated/prisma/client.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import type { PayrollFormulaStatus } from '../generated/prisma/enums.js';

const include = { concept: true, laborRegime: true, legalEntity: true };

function assertValidSyntax(formulaExpression: string, condition?: string | null) {
  try {
    parseFormula(formulaExpression);
    if (condition) parseFormula(condition);
  } catch (err) {
    if (err instanceof FormulaError) throw new BadRequestException(`Fórmula inválida: ${err.message}`);
    throw err;
  }
}

@Injectable()
export class PayrollFormulasService {
  constructor(private prisma: PrismaService, @Optional() private readonly identity?: IdentityService) {}

  /**
   * Sin modificaciones retroactivas: una vigencia (desde o hasta) no puede alcanzar un período con nómina CERRADA del
   * empleador (o de cualquiera, si la fórmula no se limita a uno). Lo pagado se corrige con una nómina de corrección.
   */
  private async assertNotClosedPeriod(day: Date | string | null | undefined, legalEntityId: string | null | undefined, what: string) {
    if (!day) return;
    const d = new Date(day);
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const closed = await this.prisma.payrollProcess.findFirst({
      where: { status: 'CLOSED', ...(legalEntityId ? { legalEntityId } : {}), payrollPeriod: { OR: [{ year: { gt: y } }, { year: y, month: { gte: m } }] } },
      orderBy: [{ payrollPeriod: { year: 'desc' } }, { payrollPeriod: { month: 'desc' } }], select: { payrollPeriod: { select: { year: true, month: true } } },
    });
    if (closed) throw new BadRequestException(`${what} ${d.toISOString().slice(0, 10)} alcanza el período ${closed.payrollPeriod.year}-${String(closed.payrollPeriod.month).padStart(2, '0')}, que tiene una nómina cerrada: use una vigencia posterior al último período cerrado (lo ya pagado se corrige con una nómina de corrección)`);
  }

  /**
   * Los conceptos legales los calcula el motor (algoritmos CT): una fórmula del operador
   * no los reemplaza. Las fórmulas configurables son para conceptos no legales.
   */
  private async assertConfigurableConcept(conceptId: string) {
    const concept = await this.prisma.payrollConcept.findUnique({ where: { id: conceptId }, select: { code: true, isSystem: true } });
    if (!concept) throw new BadRequestException('Concepto no encontrado');
    if (isLegalConcept(concept)) {
      throw new BadRequestException(`${concept.code} es un concepto legal calculado por los algoritmos del régimen (Def. Proc. Cálculo → Algoritmos legales); no admite fórmula configurable`);
    }
  }

  /**
   * CONC-001: validación integral de la definición (fórmula, condiciones, funciones del
   * catálogo, variables, cobertura, reajustabilidad, redondeo y dependencias sin ciclos).
   */
  async validate(d: { conceptId: string; formulaExpression: string; condition?: string | null; conditions?: unknown; coverage?: unknown; adjustment?: unknown; rounding?: string | null; dependsOn?: string[] | null; proportional?: boolean | null; targetGroupId?: string | null; segmentation?: string | null; stage?: string | null; legalEntityId?: string | null; laborRegimeId?: string | null }, formulaId?: string) {
    return validateDefinition(this.prisma, {
      conceptId: d.conceptId, formulaExpression: d.formulaExpression, condition: d.condition, conditions: (d.conditions ?? null) as ConditionDef[] | null,
      coverage: (d.coverage ?? null) as CoverageDef | null, adjustment: (d.adjustment ?? null) as AdjustmentDef | null, rounding: d.rounding, dependsOn: d.dependsOn, proportional: d.proportional, targetGroupId: d.targetGroupId, segmentation: d.segmentation, stage: d.stage, formulaId,
      legalEntityId: d.legalEntityId ?? null, laborRegimeId: d.laborRegimeId ?? null,
    });
  }

  private async assertValid(d: Parameters<PayrollFormulasService['validate']>[0], formulaId?: string) {
    const r = await this.validate(d, formulaId);
    if (r.errors.length) throw new BadRequestException(r.errors.join(' · '));
  }

  /**
   * SEQ-001: una fórmula ligada a un paso configurable exige que el paso exista en un plan activo o en
   * borrador y que su etapa coincida con la zona del paso (PRE antes de las bases, POST después).
   */
  private async assertSequenceStep(stepCode: string | null | undefined, stage: string | null | undefined) {
    if (!stepCode) return;
    const steps = await this.prisma.payrollSequenceStep.findMany({ where: { code: stepCode, kind: 'CONFIGURABLE', plan: { status: { in: ['ACTIVO', 'BORRADOR'] } } }, select: { zone: true, plan: { select: { version: true, status: true } } } });
    if (!steps.length) throw new BadRequestException(`El paso ${stepCode} no existe en un plan de secuencia activo ni en borrador (Define Cálculo Nómina → Secuencia de ejecución)`);
    const st = stage ?? 'PRE';
    const wrong = steps.filter((s) => s.zone !== st);
    if (wrong.length) throw new BadRequestException(`El paso ${stepCode} se ejecuta en la zona ${wrong[0].zone} (plan v${wrong[0].plan.version}): la fórmula debe ser de la etapa ${wrong[0].zone}`);
  }

  async create(dto: CreatePayrollFormulaDto, createdBy?: string) {
    if (dto.segmentation) dto.proportional = isProrated(dto.segmentation as Segmentation);
    assertValidSyntax(dto.formulaExpression, dto.condition);
    await this.assertConfigurableConcept(dto.conceptId);
    await this.assertValid(dto);
    await this.assertSequenceStep(dto.sequenceStepCode, dto.stage);
    await this.assertNotClosedPeriod(dto.effectiveFrom, dto.legalEntityId, 'La vigencia desde');

    const last = await this.prisma.payrollFormula.findFirst({
      where: { conceptId: dto.conceptId },
      orderBy: { version: 'desc' },
    });
    const version = (last?.version ?? 0) + 1;

    try {
      return await this.prisma.payrollFormula.create({
        data: { ...dto, conditions: dto.conditions as unknown as Prisma.InputJsonValue, coverage: dto.coverage as Prisma.InputJsonValue | undefined, adjustment: dto.adjustment as unknown as Prisma.InputJsonValue, version, createdBy },
        include,
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  findAll(filters: { conceptId?: string; status?: string; laborRegimeId?: string }) {
    return this.prisma.payrollFormula.findMany({
      where: {
        conceptId: filters.conceptId,
        status: filters.status as PayrollFormulaStatus | undefined,
        laborRegimeId: filters.laborRegimeId,
      },
      include,
      orderBy: [{ conceptId: 'asc' }, { version: 'desc' }],
    });
  }

  async findOne(id: string) {
    const formula = await this.prisma.payrollFormula.findUnique({ where: { id }, include });
    if (!formula) throw new NotFoundException('Fórmula no encontrada');
    return formula;
  }

  /** Nunca se edita fuera de DRAFT: para cambiar una fórmula en uso hay que crear una nueva versión. */
  async update(id: string, dto: UpdatePayrollFormulaDto) {
    const current = await this.findOne(id);
    if (current.status !== 'DRAFT') {
      throw new BadRequestException('Sólo se puede editar una fórmula en estado BORRADOR; cree una nueva versión en su lugar');
    }
    if (dto.segmentation) dto.proportional = isProrated(dto.segmentation as Segmentation);
    if (dto.conceptId) await this.assertConfigurableConcept(dto.conceptId);
    if (dto.formulaExpression || dto.condition) {
      assertValidSyntax(dto.formulaExpression ?? current.formulaExpression, dto.condition ?? current.condition);
    }
    await this.assertValid({
      conceptId: dto.conceptId ?? current.conceptId, formulaExpression: dto.formulaExpression ?? current.formulaExpression, condition: dto.condition ?? current.condition,
      conditions: dto.conditions ?? current.conditions, coverage: dto.coverage ?? current.coverage, adjustment: dto.adjustment ?? current.adjustment,
      rounding: dto.rounding ?? current.rounding, dependsOn: dto.dependsOn ?? current.dependsOn, proportional: dto.proportional ?? current.proportional,
      targetGroupId: dto.targetGroupId !== undefined ? dto.targetGroupId : current.targetGroupId, segmentation: dto.segmentation !== undefined ? dto.segmentation : current.segmentation, stage: dto.stage ?? current.stage,
      legalEntityId: dto.legalEntityId !== undefined ? dto.legalEntityId : current.legalEntityId, laborRegimeId: dto.laborRegimeId !== undefined ? dto.laborRegimeId : current.laborRegimeId,
    }, id);
    await this.assertSequenceStep(dto.sequenceStepCode !== undefined ? dto.sequenceStepCode : current.sequenceStepCode, dto.stage ?? current.stage);
    await this.assertNotClosedPeriod(dto.effectiveFrom ?? current.effectiveFrom, dto.legalEntityId !== undefined ? dto.legalEntityId : current.legalEntityId, 'La vigencia desde');
    try {
      return await this.prisma.payrollFormula.update({
        where: { id },
        data: { ...dto, conditions: dto.conditions as unknown as Prisma.InputJsonValue, coverage: dto.coverage as Prisma.InputJsonValue | undefined, adjustment: dto.adjustment as unknown as Prisma.InputJsonValue },
        include,
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    const current = await this.findOne(id);
    if (current.status !== 'DRAFT') {
      throw new BadRequestException('Sólo se puede eliminar una fórmula en estado BORRADOR; las demás se desactivan');
    }
    return this.prisma.payrollFormula.delete({ where: { id } });
  }

  private async transition(id: string, from: PayrollFormulaStatus[], to: PayrollFormulaStatus, extra: Record<string, unknown> = {}) {
    const current = await this.findOne(id);
    // CT-HAB-01: un modelo de la biblioteca de formatos no entra al cálculo productivo (se prueba; no se aprueba ni activa).
    if (['PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(to) && (await this.prisma.payrollConcept.findUnique({ where: { id: current.conceptId }, select: { isLibraryModel: true } }))?.isLibraryModel) {
      throw new BadRequestException(`${current.concept?.code ?? 'Este concepto'} es un modelo de la biblioteca de formatos: no se envía a aprobación ni se activa. Use «Duplicar concepto» y trabaje sobre la copia`);
    }
    if (!from.includes(current.status)) {
      throw new BadRequestException(
        `No se puede pasar de "${current.status}" a "${to}" (se esperaba: ${from.join(', ')})`,
      );
    }
    return this.prisma.payrollFormula.update({ where: { id }, data: { status: to, ...extra }, include });
  }

  submitForTesting(id: string) {
    return this.transition(id, ['DRAFT'], 'TESTING');
  }

  submitForApproval(id: string) {
    return this.transition(id, ['TESTING'], 'PENDING_APPROVAL');
  }

  /** Segregación por PERSONA (cuenta, correo o RUN): quien creó la versión no la aprueba, aunque tenga el rol ADMIN. */
  async approve(id: string, approvedBy?: string) {
    const f = await this.findOne(id);
    if (approvedBy && f.createdBy && this.identity && (await this.identity.same({ email: approvedBy }, { email: f.createdBy }))) throw new ForbiddenException('Segregación de funciones: quien creó esta versión de la fórmula no la aprueba');
    await this.assertNotClosedPeriod(f.effectiveFrom, f.legalEntityId, 'La vigencia desde');
    return this.transition(id, ['PENDING_APPROVAL'], 'APPROVED', { approvedBy, approvedAt: new Date() });
  }

  reject(id: string) {
    return this.transition(id, ['PENDING_APPROVAL'], 'REJECTED');
  }

  /**
   * Activa la fórmula y cierra automáticamente cualquier otra fórmula ACTIVA
   * del mismo concepto y mismo alcance (régimen jurídico + entidad legal),
   * igual que el resto de los históricos del sistema: nunca dos versiones
   * activas simultáneas para el mismo concepto y alcance.
   */
  async activate(id: string) {
    const formula = await this.findOne(id);
    if (formula.status !== 'APPROVED') {
      throw new BadRequestException(`No se puede activar una fórmula en estado "${formula.status}"; debe estar APROBADA`);
    }
    await this.assertConfigurableConcept(formula.conceptId);
    await this.assertValid(formula, formula.id);
    await this.assertNotClosedPeriod(formula.effectiveFrom, formula.legalEntityId, 'La vigencia desde');
    // SEQ-002: una fórmula ligada a un paso configurable solo se activa si el paso existe y está activo en
    // el plan de secuencia ACTIVO que rige desde su vigencia (si no, la nómina en curso quedaría bloqueada).
    if (formula.sequenceStepCode) {
      const plan = await this.prisma.payrollSequencePlan.findFirst({
        where: { status: 'ACTIVO', effectiveFrom: { lte: formula.effectiveFrom }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: formula.effectiveFrom } }] },
        include: { steps: { where: { code: formula.sequenceStepCode }, select: { active: true, zone: true } } },
      });
      const step = plan?.steps[0];
      if (!step) throw new BadRequestException(`El paso ${formula.sequenceStepCode} no está en el plan de secuencia activo al ${formula.effectiveFrom.toISOString().slice(0, 10)}: active primero el plan que lo incluye (Define Cálculo Nómina → Secuencia de ejecución)`);
      if (!step.active) throw new BadRequestException(`El paso ${formula.sequenceStepCode} está desactivado en el plan de secuencia v${plan!.version}: actívelo en una nueva versión del plan`);
      if (step.zone !== formula.stage) throw new BadRequestException(`El paso ${formula.sequenceStepCode} se ejecuta en la zona ${step.zone}: la fórmula es de la etapa ${formula.stage}`);
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.payrollFormula.updateMany({
        where: {
          conceptId: formula.conceptId,
          laborRegimeId: formula.laborRegimeId,
          legalEntityId: formula.legalEntityId,
          status: 'ACTIVE',
          id: { not: id },
        },
        // La versión reemplazada rige hasta el día anterior: sin días con dos versiones vigentes.
        data: { status: 'INACTIVE', effectiveTo: new Date(formula.effectiveFrom.getTime() - 86_400_000) },
      });
      return tx.payrollFormula.update({ where: { id }, data: { status: 'ACTIVE' }, include });
    });
  }

  async deactivate(id: string, effectiveTo?: Date) {
    const formula = await this.findOne(id);
    if (formula.status !== 'ACTIVE') {
      throw new BadRequestException('Sólo se puede desactivar una fórmula ACTIVA');
    }
    // Cerrar una vigencia dentro de un período cerrado cambiaría lo ya liquidado.
    await this.assertNotClosedPeriod(new Date((effectiveTo ?? new Date()).getTime() + 86_400_000), formula.legalEntityId, 'El término de vigencia');
    return this.prisma.payrollFormula.update({
      where: { id },
      data: { status: 'INACTIVE', effectiveTo: effectiveTo ?? new Date() },
      include,
    });
  }

  /**
   * Simulador ("Testear"): evalúa una expresión contra valores de prueba, sin grabar nada. Antes valida
   * las variables con la MISMA regla que el guardado y el motor (validateExpressions): una fórmula que
   * no se puede guardar ni calcular tampoco se testea.
   */
  async evaluate(dto: EvaluateFormulaDto) {
    if (!dto.conceptId) throw new BadRequestException('Seleccione el concepto: las variables disponibles dependen del concepto y de la etapa de cálculo');
    const check = await validateExpressions(this.prisma, {
      conceptId: dto.conceptId, formulaExpression: dto.formulaExpression, condition: dto.condition, stage: dto.stage, dependsOn: dto.dependsOn,
      segmentation: dto.segmentation, adjustment: dto.adjustment ?? null, formulaId: dto.formulaId,
      legalEntityId: dto.legalEntityId ?? null, laborRegimeId: dto.laborRegimeId ?? null, targetGroupId: dto.targetGroupId ?? null,
    });
    if (check.errors.length) throw new BadRequestException(check.errors.join(' · '));
    try {
      const result = evaluateFormula(dto.formulaExpression, { variables: dto.variables });
      const conditionMet = dto.condition ? evaluateFormula(dto.condition, { variables: dto.variables }) !== 0 : undefined;
      return { result, conditionMet };
    } catch (err) {
      if (err instanceof FormulaError) throw new BadRequestException(err.message);
      throw err;
    }
  }
}
