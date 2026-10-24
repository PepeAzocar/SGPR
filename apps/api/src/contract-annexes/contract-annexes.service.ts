import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PositionsService } from '../positions/positions.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';
import { GeneratedDocumentsService } from '../contract-documents/generated-documents.service.js';
import { assertValidRange, toDay } from '../common/effective-dating/effective-dating.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';
import { annexValidity } from '../contracts/agreement-validity.js';
import {
  AnnexDocumentDto,
  CreateContractAnnexDto,
  CreateContractAnnexTypeDto,
  UpdateContractAnnexDto,
  UpdateContractAnnexTypeDto,
} from './dto/contract-annex.dto.js';

const include = {
  annexType: true,
  matrix: { select: { id: true, code: true, name: true, documentType: true, status: true } },
  costCenter: true,
  eventReason: { include: { eventType: true } },
  generatedDocument: { select: { id: true, documentNumber: true, status: true, generatedAt: true } },
};

type AnnexType = { code: string; name: string; managementMode: string; managingModule: string | null };

/** Solo los tipos ANNEX_MAINTAINER se administran desde este mantenedor. */
function isManagedHere(type: AnnexType): boolean {
  return type.managementMode === 'ANNEX_MAINTAINER';
}

function readOnlyReason(type: AnnexType): string | null {
  if (isManagedHere(type)) return null;
  if (type.managementMode === 'EXTERNAL_MODULE') {
    return `Solo lectura — Administrado por ${type.managingModule === 'EXTENSION_HORARIA' ? 'Extensión Horaria' : (type.managingModule ?? 'otro módulo')}`;
  }
  return 'Solo lectura';
}

function present<T extends { effectiveFrom: Date; effectiveTo: Date | null; status: string; annexType: AnnexType }>(annex: T) {
  return { ...annex, validity: annexValidity(annex), readOnlyReason: readOnlyReason(annex.annexType) };
}

@Injectable()
export class ContractAnnexesService {
  constructor(
    private prisma: PrismaService,
    private documents: GeneratedDocumentsService,
    private outbox: IntegrationOutboxService,
    private positions: PositionsService,
  ) {}

  /** Evento de integración (B5): los anexos imputan atributos contractuales con vigencia. */
  private emit(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], employeeId: string, annex: { id: string; effectiveFrom: Date; effectiveTo: Date | null; updatedAt: Date }, operation: 'CREATE' | 'UPDATE' | 'CANCEL', from?: Date) {
    return this.outbox.record(tx, {
      aggregateId: employeeId, sourceType: 'CONTRACT_ANNEX', sourceTable: 'ContractAnnex', sourceId: annex.id, operation,
      effectiveFrom: from && from < annex.effectiveFrom ? from : annex.effectiveFrom, effectiveTo: annex.effectiveTo, version: annex.updatedAt,
    });
  }

  /** Todos los anexos del contrato (vigentes e históricos), incluidos los de solo lectura. */
  async list(contractId: string) {
    await this.findContract(contractId);
    const annexes = await this.prisma.contractAnnex.findMany({
      where: { contractId },
      include,
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
    return annexes.map(present);
  }

  async create(contractId: string, dto: CreateContractAnnexDto, actor: string) {
    const contract = await this.findContract(contractId);
    const type = await this.prisma.contractAnnexType.findUnique({ where: { id: dto.annexTypeId } });
    if (!type?.isActive) throw new BadRequestException('Tipo de anexo inexistente o inactivo');
    this.assertManagedHere(type);
    const period = { effectiveFrom: toDay(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? toDay(dto.effectiveTo) : null };
    assertValidRange(period.effectiveFrom, period.effectiveTo);
    await this.validateReferences({ ...dto, requiresCostCenter: type.requiresCostCenter });
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.contractAnnex.create({
          data: { ...dto, ...period, contractId, createdBy: actor, updatedBy: actor },
          include,
        });
        await this.emit(tx, contract.employeeId, row, 'CREATE');
        return row;
      });
      // POS-03: un anexo puede modificar la jornada efectiva; se advierte si la posición queda sobre su dotación.
      const c = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { positionId: true } });
      const occ = c ? (await this.positions.occupancy([c.positionId], period.effectiveFrom.toISOString().slice(0, 10))).get(c.positionId) : undefined;
      return { ...present(created), positionWarnings: occ?.overAllocated ? ['La posición queda sobre su dotación autorizada con la jornada vigente: regularice cupos u horas'] : [] };
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Corrección de un anexo aún no emitido; un anexo con documento emitido no se reescribe. */
  async update(contractId: string, id: string, dto: UpdateContractAnnexDto, actor: string) {
    const current = await this.findOwned(contractId, id);
    this.assertManagedHere(current.annexType);
    if (current.status !== 'ACTIVE') throw new ConflictException('El anexo está anulado');
    if (current.generatedDocumentId) {
      throw new ConflictException('El anexo ya tiene documento emitido: no se modifica. Anúlelo y registre uno nuevo.');
    }
    const period = {
      effectiveFrom: dto.effectiveFrom ? toDay(dto.effectiveFrom) : current.effectiveFrom,
      effectiveTo: dto.effectiveTo === undefined ? current.effectiveTo : dto.effectiveTo ? toDay(dto.effectiveTo) : null,
    };
    assertValidRange(period.effectiveFrom, period.effectiveTo);
    await this.validateReferences({
      matrixId: dto.matrixId,
      eventReasonId: dto.eventReasonId,
      costCenterId: dto.costCenterId ?? current.costCenterId ?? undefined,
      requiresCostCenter: current.annexType.requiresCostCenter,
    });
    try {
      const contract = await this.findContract(contractId);
      const updated = await this.prisma.$transaction(async (tx) => {
        const row = await tx.contractAnnex.update({ where: { id }, data: { ...dto, ...period, updatedBy: actor }, include });
        await this.emit(tx, contract.employeeId, row, 'UPDATE', current.effectiveFrom);
        return row;
      });
      return present(updated);
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Anulación lógica: conserva el anexo y su documento en la historia. */
  async annul(contractId: string, id: string, actor: string) {
    const current = await this.findOwned(contractId, id);
    this.assertManagedHere(current.annexType);
    const contract = await this.findContract(contractId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.contractAnnex.update({ where: { id }, data: { status: 'INACTIVE', updatedBy: actor }, include });
      await this.emit(tx, contract.employeeId, row, 'CANCEL');
      return row;
    });
    return present(updated);
  }

  async previewDocument(contractId: string, id: string, dto: AnnexDocumentDto) {
    const { annex, contract } = await this.documentContext(contractId, id);
    return this.documents.preview(this.documentRequest(annex, contract, dto));
  }

  /** Emite el documento del anexo con el motor documental existente y lo vincula al anexo. */
  async generateDocument(contractId: string, id: string, dto: AnnexDocumentDto, actor: string) {
    const { annex, contract } = await this.documentContext(contractId, id);
    if (annex.generatedDocumentId) throw new ConflictException('El anexo ya tiene documento emitido');
    const document = await this.documents.generate(this.documentRequest(annex, contract, dto), actor);
    if (!document) throw new BadRequestException('No se pudo generar el documento');
    const updated = await this.prisma.contractAnnex.update({
      where: { id },
      data: { generatedDocumentId: document.id, updatedBy: actor },
      include,
    });
    return present(updated);
  }

  private async documentContext(contractId: string, id: string) {
    const contract = await this.findContract(contractId);
    const annex = await this.findOwned(contractId, id);
    this.assertManagedHere(annex.annexType);
    if (annex.status !== 'ACTIVE') throw new ConflictException('El anexo está anulado');
    if (!annex.matrixId) throw new BadRequestException('Asigne una matriz de tipo ANEXO antes de generar el documento');
    return { annex, contract };
  }

  private documentRequest(
    annex: { matrixId: string | null; effectiveFrom: Date },
    contract: { id: string; employeeId: string },
    dto: AnnexDocumentDto,
  ) {
    return {
      matrixId: annex.matrixId as string,
      employeeId: contract.employeeId,
      contractId: contract.id,
      documentDate: dto.documentDate ?? new Date(),
      effectiveDate: annex.effectiveFrom,
    };
  }

  /** Separación arquitectónica: los tipos de otros módulos (ej. Extensión Horaria) son de solo lectura aquí. */
  private assertManagedHere(type: AnnexType) {
    if (!isManagedHere(type)) {
      throw new ForbiddenException(`${readOnlyReason(type)}: los anexos "${type.name}" no se crean ni modifican desde el mantenedor de Anexos`);
    }
  }

  private async validateReferences(data: {
    matrixId?: string;
    costCenterId?: string;
    eventReasonId?: string;
    requiresCostCenter: boolean;
  }) {
    if (data.matrixId) {
      const matrix = await this.prisma.contractMatrix.findUnique({ where: { id: data.matrixId } });
      if (!matrix) throw new BadRequestException('Matriz inexistente');
      if (matrix.documentType !== 'ANEXO') throw new BadRequestException(`La matriz ${matrix.code} no es de tipo ANEXO`);
      if (matrix.status !== 'ACTIVE') throw new BadRequestException(`La matriz ${matrix.code} no está activa`);
    }
    if (data.requiresCostCenter && !data.costCenterId) {
      throw new BadRequestException('Este tipo de anexo exige Centro de Costo');
    }
    if (data.costCenterId) {
      const costCenter = await this.prisma.costCenter.findUnique({ where: { id: data.costCenterId } });
      if (!costCenter || costCenter.status !== 'ACTIVE') throw new BadRequestException('Centro de Costo inexistente o inactivo');
    }
    if (data.eventReasonId) {
      const reason = await this.prisma.eventReason.findUnique({ where: { id: data.eventReasonId } });
      if (!reason?.isActive) throw new BadRequestException('Motivo del evento inexistente o inactivo');
    }
  }

  private async findContract(contractId: string) {
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { id: true, employeeId: true } });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    return contract;
  }

  private async findOwned(contractId: string, id: string) {
    const annex = await this.prisma.contractAnnex.findFirst({ where: { id, contractId }, include: { annexType: true } });
    if (!annex) throw new NotFoundException('Anexo no encontrado para este contrato');
    return annex;
  }

  // --- Catálogo Tipo de anexo ---
  listTypes() {
    return this.prisma.contractAnnexType.findMany({ orderBy: { name: 'asc' } });
  }

  async createType(dto: CreateContractAnnexTypeDto) {
    try {
      return await this.prisma.contractAnnexType.create({ data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async updateType(id: string, dto: UpdateContractAnnexTypeDto) {
    try {
      return await this.prisma.contractAnnexType.update({ where: { id }, data: dto });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async removeType(id: string) {
    try {
      return await this.prisma.contractAnnexType.delete({ where: { id } });
    } catch (err) {
      rethrowDeleteConflict(err, 'No se puede eliminar: hay anexos registrados con este tipo. Desactívelo en su lugar.');
    }
  }
}
