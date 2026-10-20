import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { CreateContractDto } from './dto/create-contract.dto.js';
import { UpdateContractDto } from './dto/update-contract.dto.js';
import { rethrowAsHttpError, rethrowDeleteConflict } from '../common/utils/prisma-error.util.js';
import { GeneratedDocumentsService } from '../contract-documents/generated-documents.service.js';
import { contractValidity } from './agreement-validity.js';
import { ContractDocumentDto } from './dto/contract-document.dto.js';

const include = {
  employee: true,
  position: { include: { department: true } },
  legalEntity: true,
  laborRegime: true,
  contractType: true,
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
  ) {}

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
    checkMatrix: boolean;
  }) {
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
   * Un colaborador puede tener más de un contrato activo (ej. renovaciones
   * consecutivas de plazo fijo) siempre que sus vigencias no se traslapen.
   * Cada vez que un contrato queda activo con una fecha de inicio/término
   * determinada, cualquier otro contrato activo del mismo colaborador cuya
   * vigencia se superponga con la de éste se marca automáticamente como
   * inactivo: no se rechaza la operación, se resuelve el conflicto.
   */
  private async deactivateOverlapping(
    tx: Prisma.TransactionClient,
    employeeId: string,
    contractId: string,
    startDate: Date,
    endDate: Date | null,
  ) {
    const overlapping = await tx.contract.findMany({
      where: {
        employeeId,
        id: { not: contractId },
        isActive: true,
        OR: [{ endDate: null }, { endDate: { gte: startDate } }],
        ...(endDate ? { startDate: { lte: endDate } } : {}),
      },
      select: { id: true },
    });
    if (overlapping.length > 0) {
      await tx.contract.updateMany({
        where: { id: { in: overlapping.map((c) => c.id) } },
        data: { isActive: false },
      });
    }
  }

  async create(dto: CreateContractDto) {
    await this.validateAgreement({ ...dto, checkMatrix: true });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.contract.create({ data: dto, include });
        if (created.isActive) {
          await this.deactivateOverlapping(tx, created.employeeId, created.id, created.startDate, created.endDate);
        }
        return withValidity(created);
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** Historial contractual completo (todos los contratos, no solo el vigente). */
  async findAll(employeeId?: string) {
    const contracts = await this.prisma.contract.findMany({
      where: { employeeId },
      include,
      orderBy: [{ startDate: 'desc' }, { sequenceNumber: 'desc' }],
    });
    return contracts.map(withValidity);
  }

  async findOne(id: string) {
    const contract = await this.prisma.contract.findUnique({ where: { id }, include });
    if (!contract) throw new NotFoundException('Contrato no encontrado');
    return withValidity(contract);
  }

  async update(id: string, dto: UpdateContractDto) {
    const current = await this.findOne(id);
    // La matriz de origen no se reemplaza una vez registrada (trazabilidad);
    // un contrato anterior a la regla puede recibirla por primera vez.
    if (dto.matrixId !== undefined && current.matrixId && dto.matrixId !== current.matrixId) {
      throw new BadRequestException('La Matriz Contractual de origen de un contrato no se puede reemplazar');
    }
    // Todo contrato que se modifique debe quedar con Centro de Costo, incluidos
    // los anteriores a la regla (se asigna explícitamente; nunca se infiere).
    await this.validateAgreement({
      costCenterId: dto.costCenterId ?? current.costCenterId,
      matrixId: dto.matrixId ?? current.matrixId,
      eventReasonId: dto.eventReasonId,
      contractTypeId: dto.contractTypeId ?? current.contractTypeId,
      laborRegimeId: dto.laborRegimeId ?? current.laborRegimeId,
      checkMatrix: dto.matrixId !== undefined && dto.matrixId !== current.matrixId,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.contract.update({ where: { id }, data: dto, include });
        if (updated.isActive) {
          await this.deactivateOverlapping(tx, updated.employeeId, updated.id, updated.startDate, updated.endDate);
        }
        return withValidity(updated);
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      return await this.prisma.contract.delete({ where: { id } });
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
