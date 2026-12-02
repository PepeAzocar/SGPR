import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { contractChangeSpan } from './contract-change-span.js';
import { Prisma } from '../generated/prisma/client.js';
import { CreateContractDto } from './dto/create-contract.dto.js';
import { UpdateContractDto } from './dto/update-contract.dto.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';
import { GeneratedDocumentsService } from '../contract-documents/generated-documents.service.js';
import { contractValidity, dayOf, todayDay } from './agreement-validity.js';
import { PayrollDataLoaderService } from '../payroll-data/payroll-data-loader.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { PositionsService } from '../positions/positions.service.js';
import { PayrollDataSourcesService } from '../payroll-data/payroll-data-sources.service.js';
import { findOverlappingContract, type ContractPeriod } from './contract-overlap.js';
import { ContractDocumentDto } from './dto/contract-document.dto.js';
import { regimeTermsErrors } from './regime-rules.js';
import { ContractRegimesService } from './contract-regimes.js';

/** Estado real de la nómina en los mensajes de bloqueo. */
const STATUS_LABEL: Record<string, string> = { CLOSED: 'Cerrada', APPROVED: 'Aprobada', CALCULATED: 'Calculada', DRAFT: 'Calculada' };

/** GPR-C01: campos que no se modifican en un contrato alcanzado por nóminas iniciadas o cerradas. */
const PAYROLL_PROTECTED = ['employeeId', 'legalEntityId', 'laborRegimeId', 'contractTypeId', 'staffCategoryId', 'startDate', 'baseSalary', 'weeklyHours', 'gratificationMode', 'workdayExemption'] as const;
const APS_NATURE: Record<string, string> = { MUNICIPALITY: 'MUNICIPALIDAD', MUNICIPAL_CORPORATION: 'CORPORACION_MUNICIPAL' };

const include = {
  employee: true,
  position: { include: { department: true } },
  legalEntity: true,
  laborRegime: true,
  contractType: true,
  staffCategory: true,
  costCenter: true,
  matrix: { select: { id: true, code: true, name: true, documentType: true, status: true } },
  eventReason: { include: { eventType: true } },
  // Documentos propios del contrato; los de anexos se consultan en el mantenedor de Anexos.
  generatedDocuments: {
    where: { documentType: 'CONTRATO' },
    select: { id: true, documentNumber: true, documentType: true, status: true, generatedAt: true, matrixCodeSnapshot: true },
    orderBy: { generatedAt: 'desc' as const },
  },
  _count: { select: { annexes: true } },
};

/** Agrega la vigencia derivada de las fechas (regla única en agreement-validity). */
function withValidity<T extends { startDate: Date; endDate: Date | null; isActive: boolean }>(contract: T) {
  return { ...contract, validity: contractValidity(contract) };
}

@Injectable()
export class ContractsService {
  constructor(
    private prisma: PrismaService,
    private documents: GeneratedDocumentsService,
    private payrollData: PayrollDataLoaderService,
    private outbox: IntegrationOutboxService,
    private payrollDataSources: PayrollDataSourcesService,
    private positions: PositionsService,
    private readonly scope: EmployerScopeService,
    private readonly regimes: ContractRegimesService,
  ) {}

  /**
   * Sueldo base y jornada vigentes hoy (o al inicio/término si el contrato aún no
   * rige o ya terminó), con anexos y eventos con fecha. Los campos baseSalary y
   * weeklyHours del contrato son los valores pactados al origen y no se reescriben.
   */
  private async withEffectiveTerms<T extends { id: string; startDate: Date; endDate: Date | null }>(contracts: T[]) {
    const terms = await this.payrollDataSources.contractTerms(contracts, todayDay());
    return contracts.map((c) => ({ ...c, effectiveTerms: terms.get(c.id) ?? null }));
  }

  /**
   * Reglas del acuerdo contractual: Centro de Costo obligatorio y activo;
   * Matriz Contractual ACTIVA de tipo CONTRATO y compatible con el tipo y
   * régimen del contrato; motivo (si se indica) activo. Las FK de Posición,
   * entidad, régimen y tipo las valida la base de datos.
   */
  private async validateAgreement(data: {
    costCenterId?: string | null;
    matrixId?: string | null;
    eventReasonId?: string | null;
    contractTypeId: string;
    laborRegimeId: string;
    staffCategoryId?: string | null;
    startDate: Date;
    endDate: Date | null;
    checkMatrix: boolean;
    /** Exige vigencia del tipo y del estamento solo cuando se asignan (alta o cambio). */
    checkClassification: boolean;
    /** GPR-C01: reglas del régimen (jornada, gratificación, tipo según empleador) en alta o cambio de esos términos. */
    regimeTerms?: { legalEntityId: string; weeklyHours: number | null | undefined; gratificationMode: string | null | undefined; workdayExemption: string | null | undefined };
  }) {
    if (data.endDate && dayOf(data.endDate) < dayOf(data.startDate)) {
      throw new BadRequestException('La fecha de término del contrato no puede ser anterior a la fecha de inicio');
    }

    const contractType = await this.prisma.contractType.findUnique({ where: { id: data.contractTypeId } });
    if (!contractType) throw new BadRequestException('Tipo de contrato inexistente');
    if (contractType.laborRegimeId !== data.laborRegimeId) {
      throw new BadRequestException(`El tipo de contrato ${contractType.code} no pertenece al régimen jurídico del contrato`);
    }
    if (data.checkClassification && !contractType.isActive) {
      throw new BadRequestException(`El tipo de contrato ${contractType.code} no está activo`);
    }
    if (data.regimeTerms) {
      const [regime, le] = await Promise.all([
        this.prisma.laborRegime.findUnique({ where: { id: data.laborRegimeId }, select: { code: true, engineRegime: true } }),
        this.prisma.legalEntity.findUnique({ where: { id: data.regimeTerms.legalEntityId }, select: { employerNature: true, apsAdministrativeEntityProfile: { select: { entityType: true } } } }),
      ]);
      const errors = regimeTermsErrors({
        regimeCode: regime?.code ?? '', engineRegime: regime?.engineRegime ?? null, contractTypeCode: contractType.code, weeklyHours: data.regimeTerms.weeklyHours, startDay: dayOf(data.startDate),
        gratificationMode: data.regimeTerms.gratificationMode, workdayExemption: data.regimeTerms.workdayExemption,
        employerNature: le?.employerNature ?? APS_NATURE[le?.apsAdministrativeEntityProfile?.entityType ?? ''] ?? null,
      });
      if (errors.length) throw new BadRequestException(errors.join('; '));
    }

    if (!data.staffCategoryId) throw new BadRequestException('Debe seleccionar el Estamento del contrato');
    const staffCategory = await this.prisma.staffCategory.findUnique({ where: { id: data.staffCategoryId } });
    if (!staffCategory) throw new BadRequestException('Estamento inexistente');
    if (staffCategory.laborRegimeId !== data.laborRegimeId) {
      throw new BadRequestException(`El estamento ${staffCategory.code} no pertenece al régimen jurídico del contrato`);
    }
    if (data.checkClassification && !staffCategory.isActive) {
      throw new BadRequestException(`El estamento ${staffCategory.code} no está activo`);
    }

    if (!data.costCenterId) throw new BadRequestException('El contrato debe tener un Centro de Costo');
    const costCenter = await this.prisma.costCenter.findUnique({ where: { id: data.costCenterId } });
    if (!costCenter) throw new BadRequestException('Centro de Costo inexistente');
    if (costCenter.status !== 'ACTIVE') throw new BadRequestException(`El Centro de Costo ${costCenter.code} no está activo`);

    if (data.checkMatrix) {
      if (!data.matrixId) throw new BadRequestException('Debe seleccionar la Matriz Contractual del contrato');
      const matrix = await this.prisma.contractMatrix.findUnique({ where: { id: data.matrixId } });
      if (!matrix) throw new BadRequestException('Matriz contractual inexistente');
      if (matrix.documentType !== 'CONTRATO') throw new BadRequestException(`La matriz ${matrix.code} no es de tipo CONTRATO`);
      if (matrix.status !== 'ACTIVE') throw new BadRequestException(`La matriz ${matrix.code} no está activa`);
      if (matrix.contractTypeId && matrix.contractTypeId !== data.contractTypeId) {
        throw new BadRequestException(`La matriz ${matrix.code} corresponde a otro tipo de contrato`);
      }
      if (matrix.legalRegimeId && matrix.legalRegimeId !== data.laborRegimeId) {
        throw new BadRequestException(`La matriz ${matrix.code} corresponde a otro régimen jurídico`);
      }
    }

    if (data.eventReasonId) {
      const reason = await this.prisma.eventReason.findUnique({ where: { id: data.eventReasonId } });
      if (!reason?.isActive) throw new BadRequestException('Motivo del evento inexistente o inactivo');
    }
  }

  /**
   * D10: un colaborador puede tener contratos activos simultáneos solo en
   * estamentos distintos; dentro del mismo estamento las vigencias no pueden
   * traslaparse (los contratos sucesivos sí son válidos). Se rechaza la
   * operación con el contrato en conflicto; nunca se desactivan otros
   * contratos. La restricción de exclusión de PostgreSQL cubre la concurrencia.
   */
  private async assertNoOverlap(tx: Prisma.TransactionClient, candidate: ContractPeriod) {
    if (!candidate.isActive) return;
    const siblings = await tx.contract.findMany({
      where: { employeeId: candidate.employeeId, staffCategoryId: candidate.staffCategoryId, isActive: true },
      select: { id: true, employeeId: true, staffCategoryId: true, startDate: true, endDate: true, isActive: true, contractNumber: true },
    });
    const conflict = findOverlappingContract(candidate, siblings);
    if (conflict) {
      const until = conflict.endDate ? dayOf(conflict.endDate) : 'sin término';
      throw new ConflictException(
        `El colaborador ya tiene el contrato N° ${conflict.contractNumber} activo en el mismo estamento ` +
          `(${dayOf(conflict.startDate)} → ${until}); las vigencias no pueden traslaparse`,
      );
    }
  }

  /** APS-01: código del régimen (para las reglas propias de la Ley 19.378). */
  private async regimeCode(laborRegimeId: string) {
    return (await this.prisma.laborRegime.findUnique({ where: { id: laborRegimeId }, select: { code: true } }))?.code ?? null;
  }

  async create(dto: CreateContractDto) {
    const isActive = dto.isActive ?? true;
    // APS-01 (F1-07): el Sueldo Base APS no se pacta ni se digita; se determina (carrera → escala aprobada → jornada).
    if ((await this.regimeCode(dto.laborRegimeId)) === 'LEY_19378' && Number(dto.baseSalary ?? 0) !== 0) {
      throw new BadRequestException('Ley 19.378: el Sueldo Base APS no se pacta ni se digita; registre el contrato con sueldo base 0. Lo determina la carrera funcionaria (categoría y nivel aprobados) con la escala aprobada, y lo actualiza la determinación aprobada y controlada');
    }
    // MREG-01: empleador dentro del alcance del operador y régimen habilitado para formalizar
    // (los regímenes PREPARADO no se formalizan hasta incorporar y validar sus reglas).
    await this.scope.assert([dto.legalEntityId]);
    await this.regimes.assertFormalizable(dto);
    await this.regimes.assertRequirementsMet(dto);
    await this.validateAgreement({ ...dto, endDate: dto.endDate ?? null, checkMatrix: true, checkClassification: true,
      regimeTerms: { legalEntityId: dto.legalEntityId, weeklyHours: dto.weeklyHours, gratificationMode: dto.gratificationMode, workdayExemption: dto.workdayExemption } });
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertNoOverlap(tx, { ...dto, endDate: dto.endDate ?? null, isActive });
        // POS-03: capacidad y cobertura de la posición; se conserva la versión de la posición utilizada.
        const hiring = await this.positions.hiringCheck({ positionId: dto.positionId, laborRegimeId: dto.laborRegimeId, startDate: dto.startDate, endDate: dto.endDate ?? null, weeklyHours: dto.weeklyHours ?? 45,
          coverageType: dto.coverageType, replacesContractId: dto.replacesContractId, coveredWeeklyHours: dto.coveredWeeklyHours }, tx);
        const { hiringDraftId: _draft, ...contractData } = dto;
        const created = await tx.contract.create({ data: { ...contractData, positionVersionId: hiring.positionVersionId }, include });
        // B5: el cambio se integra a las Clases de Datos por el procesador (outbox, D7).
        await this.outbox.record(tx, {
          aggregateId: created.employeeId, sourceType: 'CONTRACT', sourceTable: 'Contract', sourceId: created.id, operation: 'CREATE',
          effectiveFrom: created.startDate, effectiveTo: created.endDate, version: created.updatedAt,
          // MREG-01: trazabilidad de la clasificación de la relación (régimen, estamento, modalidad, empleador).
          payload: { fields: Object.keys(dto), classification: { legalEntityId: created.legalEntityId, laborRegime: created.laborRegime.code, staffCategory: created.staffCategory.code, contractType: created.contractType.code } },
        });
        return { ...withValidity(created), positionWarnings: hiring.warnings };
      });
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      rethrowAsHttpError(err);
    }
  }

  /** Historial contractual completo (todos los contratos, no solo el vigente). */
  async findAll(employeeId?: string) {
    // ACC-FIX: solo contratos de las empresas del alcance del usuario (sin restricción: payroll.scope.global).
    const contracts = await this.prisma.contract.findMany({
      where: { employeeId, ...(await this.scope.where('legalEntityId')) },
      include,
      orderBy: [{ startDate: 'desc' }, { sequenceNumber: 'desc' }],
    });
    return this.withEffectiveTerms(contracts.map(withValidity));
  }

  async findOne(id: string) {
    const contract = await this.prisma.contract.findUnique({ where: { id }, include });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    // MREG-01: un contrato de otra empresa no se consulta ni se opera fuera del alcance del usuario.
    await this.scope.assert([contract.legalEntityId]);
    return (await this.withEffectiveTerms([withValidity(contract)]))[0];
  }

  async update(id: string, dto: UpdateContractDto) {
    const current = await this.findOne(id);
    // GPR-C01: sin modificaciones retroactivas: un contrato alcanzado por nóminas iniciadas o cerradas
    // cambia sus términos por anexo o evento con fecha (no reescribiendo el origen).
    const same = (k: (typeof PAYROLL_PROTECTED)[number]) => {
      const a = (dto as Record<string, unknown>)[k], b = (current as Record<string, unknown>)[k];
      if (a === undefined) return true;
      if (a instanceof Date || b instanceof Date) return a !== null && b !== null && dayOf(new Date(a as Date)) === dayOf(new Date(b as Date));
      if (typeof a === 'number' || (b !== null && typeof b === 'object')) return Number(a) === Number(b);
      return (a ?? null) === (b ?? null);
    };
    const changed = PAYROLL_PROTECTED.filter((k) => !same(k));
    // APS-01 (E): un contrato no se convierte a ni desde la Ley 19.378 cambiando un campo.
    if (!same('laborRegimeId')) {
      const target = await this.regimeCode(dto.laborRegimeId!);
      if (current.laborRegime.code === 'LEY_19378' || target === 'LEY_19378') {
        throw new ConflictException('Un contrato vigente no se convierte a ni desde la Ley 19.378 cambiando su régimen: termine el vínculo y formalice una nueva contratación en el régimen que corresponda (o acredite la excepción legal mediante el procedimiento formal)');
      }
    }
    // APS-01 (F1-07): el sueldo base de un contrato APS solo lo actualiza una determinación aprobada y controlada.
    if (current.laborRegime.code === 'LEY_19378' && !same('baseSalary')) {
      throw new BadRequestException('Ley 19.378: el Sueldo Base APS no se digita; lo actualiza la determinación del sueldo base aprobada y controlada (Carrera APS)');
    }
    // MREG-01: cambiar de régimen o de empleador no permite saltarse la clasificación ni el alcance.
    if (!same('laborRegimeId') || !same('legalEntityId')) {
      const target = { legalEntityId: dto.legalEntityId ?? current.legalEntityId, laborRegimeId: dto.laborRegimeId ?? current.laborRegimeId };
      await this.scope.assert([target.legalEntityId]);
      await this.regimes.assertFormalizable(target);
    }
    if (changed.length) {
      const reached = await this.reachedPeriods(current);
      if (reached.length) {
        throw new ConflictException(`El contrato está alcanzado por nóminas iniciadas o cerradas (${reached.join(', ')}): ${changed.join(', ')} no se modifica retroactivamente; registre el cambio mediante anexo o evento con fecha`);
      }
    }
    // La matriz de origen no se reemplaza una vez registrada (trazabilidad);
    // un contrato anterior a la regla puede recibirla por primera vez.
    if (dto.matrixId !== undefined && current.matrixId && dto.matrixId !== current.matrixId) {
      throw new BadRequestException('La Matriz Contractual de origen de un contrato no se puede reemplazar');
    }
    // Todo contrato que se modifique debe quedar con Centro de Costo, incluidos
    // los anteriores a la regla (se asigna explícitamente; nunca se infiere).
    // Estado resultante del contrato (modificación o prórroga del término).
    const next = {
      id,
      employeeId: dto.employeeId ?? current.employeeId,
      staffCategoryId: dto.staffCategoryId ?? current.staffCategoryId,
      laborRegimeId: dto.laborRegimeId ?? current.laborRegimeId,
      contractTypeId: dto.contractTypeId ?? current.contractTypeId,
      startDate: dto.startDate ?? current.startDate,
      endDate: dto.endDate !== undefined ? dto.endDate : current.endDate,
      isActive: dto.isActive ?? current.isActive,
    };
    await this.validateAgreement({
      costCenterId: dto.costCenterId ?? current.costCenterId,
      matrixId: dto.matrixId ?? current.matrixId,
      eventReasonId: dto.eventReasonId,
      contractTypeId: next.contractTypeId,
      laborRegimeId: next.laborRegimeId,
      staffCategoryId: next.staffCategoryId,
      startDate: next.startDate,
      endDate: next.endDate,
      checkMatrix: dto.matrixId !== undefined && dto.matrixId !== current.matrixId,
      checkClassification:
        next.contractTypeId !== current.contractTypeId ||
        next.staffCategoryId !== current.staffCategoryId ||
        next.laborRegimeId !== current.laborRegimeId,
      // Reglas del régimen solo si cambian los términos que gobiernan (sin exigencia retroactiva a contratos antiguos).
      regimeTerms: (['laborRegimeId', 'contractTypeId', 'weeklyHours', 'startDate', 'gratificationMode', 'workdayExemption', 'legalEntityId'] as const).some((k) => !same(k))
        ? { legalEntityId: dto.legalEntityId ?? current.legalEntityId, weeklyHours: dto.weeklyHours ?? current.weeklyHours, gratificationMode: dto.gratificationMode !== undefined ? dto.gratificationMode : current.gratificationMode, workdayExemption: dto.workdayExemption !== undefined ? dto.workdayExemption : current.workdayExemption }
        : undefined,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertNoOverlap(tx, next);
        // POS-03: si cambia la posición, la vigencia, la jornada o la cobertura, se revalida la capacidad.
        const touches = (['positionId', 'startDate', 'endDate', 'weeklyHours', 'coverageType', 'replacesContractId', 'coveredWeeklyHours', 'laborRegimeId'] as const).some((k) => (dto as Record<string, unknown>)[k] !== undefined);
        let positionVersionId: string | null | undefined;
        if (touches) {
          const hiring = await this.positions.hiringCheck({ positionId: dto.positionId ?? current.positionId, laborRegimeId: next.laborRegimeId, startDate: next.startDate, endDate: next.endDate, weeklyHours: dto.weeklyHours ?? current.weeklyHours,
            coverageType: dto.coverageType ?? current.coverageType, replacesContractId: dto.replacesContractId !== undefined ? dto.replacesContractId : current.replacesContractId,
            coveredWeeklyHours: dto.coveredWeeklyHours !== undefined ? dto.coveredWeeklyHours : current.coveredWeeklyHours === null ? null : Number(current.coveredWeeklyHours), excludeContractId: id,
            requireOperative: !!dto.positionId && dto.positionId !== current.positionId }, tx);
          if (dto.positionId && dto.positionId !== current.positionId) positionVersionId = hiring.positionVersionId;
        }
        const updated = await tx.contract.update({ where: { id }, data: { ...dto, ...(positionVersionId !== undefined ? { positionVersionId } : {}) }, include });
        // Si el contrato cambió de colaborador, ambos agregados reciben el evento.
        // PRORROGA-FE: la Fecha Efectiva del evento es el primer día cuyo tratamiento cambia (una prórroga
        // rige desde el día siguiente al término anterior), no la fecha de inicio original del contrato.
        const changedFields = Object.keys(dto).filter((k) => !same(k as (typeof PAYROLL_PROTECTED)[number]));
        const span = contractChangeSpan(current, updated, changedFields);
        const dayOrNull = (d: Date | null) => (d ? dayOf(d) : null);
        await this.outbox.record(tx, [...new Set([current.employeeId, updated.employeeId])].map((employeeId) => ({
          aggregateId: employeeId, sourceType: 'CONTRACT' as const, sourceTable: 'Contract', sourceId: id, operation: 'UPDATE' as const,
          effectiveFrom: span.from, effectiveTo: span.to, version: updated.updatedAt,
          payload: { fields: changedFields, change: span.kind, startDate: { before: dayOf(current.startDate), after: dayOf(updated.startDate) }, endDate: { before: dayOrNull(current.endDate), after: dayOrNull(updated.endDate) } },
        })));
        return withValidity(updated);
      });
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      rethrowAsHttpError(err);
    }
  }

  /** Períodos (MM-AAAA) de nóminas regulares iniciadas o cerradas que alcanzan la vigencia del contrato. */
  async reachedPeriods(contract: { legalEntityId: string; laborRegimeId: string; startDate: Date; endDate: Date | null }) {
    const periods = await this.prisma.payrollProcess.findMany({
      where: { type: 'REGULAR', status: { not: 'PLANNED' }, legalEntityId: contract.legalEntityId, laborRegimeId: contract.laborRegimeId },
      select: { status: true, payrollPeriod: { select: { year: true, month: true } } },
    });
    const start = dayOf(contract.startDate), end = contract.endDate ? dayOf(contract.endDate) : '9999-12-31';
    return periods.filter(({ payrollPeriod: p }) => {
      const from = `${p.year}-${String(p.month).padStart(2, '0')}-01`, to = new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10);
      return from <= end && to >= start;
    }).map(({ status, payrollPeriod: p }) => `${String(p.month).padStart(2, '0')}-${p.year}: ${STATUS_LABEL[status] ?? 'En proceso'}`).sort();
  }

  async remove(id: string) {
    const contract = await this.findOne(id);
    // B5: un contrato cuya vigencia alcanza una nómina regular iniciada o cerrada no se
    // elimina (ni sus antecedentes de nómina): se necesitan para reproducirla. Se termina
    // o desactiva en su lugar. PostgreSQL aplica la misma regla a la purga.
    const periods = await this.prisma.payrollProcess.findMany({
      where: { type: 'REGULAR', status: { not: 'PLANNED' }, legalEntityId: contract.legalEntityId, laborRegimeId: contract.laborRegimeId },
      select: { status: true, payrollPeriod: { select: { year: true, month: true } } },
    });
    const start = dayOf(contract.startDate);
    const end = contract.endDate ? dayOf(contract.endDate) : null;
    const reached = periods.filter(({ payrollPeriod: p }) => {
      const from = `${p.year}-${String(p.month).padStart(2, '0')}-01`;
      const to = new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10);
      return from <= (end ?? '9999-12-31') && to >= start;
    });
    if (reached.length) {
      const list = reached.map(({ status, payrollPeriod: p }) => `${String(p.month).padStart(2, '0')}-${p.year}: ${STATUS_LABEL[status] ?? 'En proceso'}`).sort().join(', ');
      throw new ConflictException(
        `No se puede eliminar: el contrato está alcanzado por nóminas iniciadas o cerradas (${list}); sus antecedentes se conservan para reproducirlas. Registre su término o desactívelo.`,
      );
    }
    try {
      // Un contrato eliminable (sin liquidaciones ni otros registros) arrastra sus
      // antecedentes de nómina derivados; si la eliminación falla, nada cambia.
      return await this.prisma.$transaction(async (tx) => {
        const doomed = await tx.contract.findUniqueOrThrow({ where: { id } });
        await this.outbox.record(tx, {
          aggregateId: doomed.employeeId, sourceType: 'CONTRACT', sourceTable: 'Contract', sourceId: id, operation: 'DELETE',
          effectiveFrom: doomed.startDate, effectiveTo: doomed.endDate,
        });
        await this.payrollData.purgeDerived(tx, { contractId: id });
        return tx.contract.delete({ where: { id } });
      });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: el contrato tiene registros asociados');
    }
  }

  /** Vista previa del documento del contrato con SU matriz contractual (no persiste). */
  async previewDocument(id: string, dto: ContractDocumentDto) {
    const contract = await this.requireContractMatrix(id);
    return this.documents.preview(this.documentRequest(contract, dto));
  }

  /** Emisión definitiva: congela contenido y tokens (motor documental existente). */
  async generateDocument(id: string, dto: ContractDocumentDto, generatedBy: string) {
    const contract = await this.requireContractMatrix(id);
    return this.documents.generate(this.documentRequest(contract, dto), generatedBy);
  }

  private async requireContractMatrix(id: string) {
    const contract = await this.findOne(id);
    if (!contract.matrixId) {
      throw new BadRequestException('El contrato no tiene Matriz Contractual asociada; asígnela antes de generar el documento');
    }
    return contract;
  }

  private documentRequest(
    contract: { id: string; employeeId: string; matrixId: string | null; startDate: Date },
    dto: ContractDocumentDto,
  ) {
    return {
      matrixId: contract.matrixId as string,
      employeeId: contract.employeeId,
      contractId: contract.id,
      documentDate: dto.documentDate ?? new Date(),
      effectiveDate: contract.startDate,
    };
  }
}
