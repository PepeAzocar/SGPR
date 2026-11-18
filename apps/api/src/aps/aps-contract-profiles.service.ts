import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { dayOf } from '../contracts/agreement-validity.js';
import { CreateApsContractProfileDto } from './dto/create-aps-contract-profile.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { APS_PART_TIME_MIN_CATEGORIES, APS_PART_TIME_MIN_HOURS, STATUTE_MAX_WEEKLY_HOURS } from '../contracts/regime-rules.js';

const include = { category: true, facility: { include: { commune: true } } };

function sum(...values: (number | null | undefined)[]): number {
  return values.reduce((acc: number, v) => acc + (v ? Number(v) : 0), 0);
}

// Perfil remuneracional APS del contrato — puente hacia Nómina (ver
// docs/ley-19378-modelo-fisico.md sección 13). Nunca se edita una versión:
// cada cambio crea una nueva versión y cierra (SUPERSEDED) la anterior, igual
// que PayrollFormula y ContractTemplateVersion.
@Injectable()
export class ApsContractProfilesService {
  constructor(private prisma: PrismaService, private outbox: IntegrationOutboxService, private scope: EmployerScopeService) {}

  private async assertApsContract(contractId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: { laborRegime: true },
    });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    await this.scope.assert([contract.legalEntityId]);
    if (contract.laborRegime.code !== 'LEY_19378') {
      throw new BadRequestException(
        'El perfil remuneracional APS sólo aplica a contratos bajo el Estatuto de Atención Primaria de Salud Municipal (Ley N°19.378)',
      );
    }
    return contract;
  }

  async findCurrent(contractId: string) {
    await this.assertApsContract(contractId);
    const profile = await this.prisma.apsContractProfile.findFirst({
      where: { contractId, status: 'ACTIVE' },
      include,
      orderBy: { version: 'desc' },
    });
    if (!profile) throw new NotFoundException('El contrato aún no tiene un perfil remuneracional APS');
    return profile;
  }

  async history(contractId: string) {
    await this.assertApsContract(contractId);
    return this.prisma.apsContractProfile.findMany({
      where: { contractId },
      include,
      orderBy: { version: 'desc' },
    });
  }

  async create(contractId: string, dto: CreateApsContractProfileDto) {
    const contract = await this.assertApsContract(contractId);
    // GPR-C01 (Ley 19.378, art. 15): jornada ordinaria de 44 horas; en jornada parcial, técnicos,
    // administrativos y auxiliares (categorías C a F) no menos de 22. La jornada es la del contrato.
    if (dto.weeklyHours !== contract.weeklyHours) {
      throw new BadRequestException(`Las horas del perfil APS (${dto.weeklyHours}) deben coincidir con la jornada del contrato (${contract.weeklyHours}); modifique la jornada por anexo`);
    }
    if (dto.weeklyHours > STATUTE_MAX_WEEKLY_HOURS) throw new BadRequestException(`Ley 19.378, art. 15: la jornada ordinaria es de ${STATUTE_MAX_WEEKLY_HOURS} horas semanales`);
    const category = await this.prisma.apsEmployeeCategory.findUnique({ where: { id: dto.categoryId }, select: { code: true } });
    if (!category) throw new BadRequestException('Categoría funcionaria inexistente');
    if (APS_PART_TIME_MIN_CATEGORIES.includes(category.code) && dto.weeklyHours < APS_PART_TIME_MIN_HOURS) {
      throw new BadRequestException(`Ley 19.378, art. 15: en jornada parcial la categoría ${category.code} no puede tener menos de ${APS_PART_TIME_MIN_HOURS} horas semanales`);
    }

    const totalApsAssignments = sum(
      dto.primaryCareAssignmentAmount,
      dto.zoneAmount,
      dto.difficultPerformanceAmount,
      dto.responsibilityAmount,
      dto.meritAmount,
      dto.specialAssignmentAmount,
      dto.postgraduateAssignmentAmount,
    );

    try {
      return await this.prisma.$transaction(async (tx) => {
        const previous = await tx.apsContractProfile.findFirst({
          where: { contractId, status: 'ACTIVE' },
          orderBy: { version: 'desc' },
        });

        // MREG-03: la versión rige desde su Fecha Efectiva (no desde el registro); la anterior se cierra el día previo.
        const from = dto.effectiveFrom;
        const fromDay = dayOf(from);
        if (fromDay < dayOf(contract.startDate) || (contract.endDate && fromDay > dayOf(contract.endDate))) {
          throw new BadRequestException('La Fecha Efectiva del perfil debe estar dentro de la vigencia del contrato');
        }
        if (previous && fromDay <= dayOf(previous.effectiveFrom)) {
          throw new BadRequestException(`La nueva versión debe regir después de la vigente (desde ${dayOf(previous.effectiveFrom)})`);
        }
        const reached = await tx.payrollProcess.findMany({
          where: { type: 'REGULAR', status: { not: 'PLANNED' }, legalEntityId: contract.legalEntityId, laborRegimeId: contract.laborRegimeId },
          select: { payrollPeriod: { select: { year: true, month: true } } },
        });
        const hit = reached.find(({ payrollPeriod: p }) => new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10) >= fromDay);
        if (hit) throw new BadRequestException(`La Fecha Efectiva ${fromDay} alcanza un período de nómina iniciado o cerrado (${String(hit.payrollPeriod.month).padStart(2, '0')}-${hit.payrollPeriod.year}): use una fecha posterior`);
        if (previous) {
          await tx.apsContractProfile.update({
            where: { id: previous.id },
            data: { status: 'SUPERSEDED', effectiveTo: new Date(from.getTime() - 86_400_000) },
          });
        }
        await this.outbox.record(tx, {
          aggregateId: contract.employeeId, sourceType: 'CONTRACT_PROFILE', sourceTable: 'ApsContractProfile', sourceId: contractId, operation: previous ? 'UPDATE' : 'CREATE',
          effectiveFrom: from, effectiveTo: contract.endDate, payload: { fields: ['CTR.CATEGORIA_FUNCIONARIA', 'CTR.NIVEL'], version: (previous?.version ?? 0) + 1 },
        });

        return tx.apsContractProfile.create({
          data: {
            ...dto,
            contractId,
            totalApsAssignments,
            version: (previous?.version ?? 0) + 1,
            status: 'ACTIVE',
            effectiveFrom: from,
          },
          include,
        });
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }
}
