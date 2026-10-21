import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import { DOCUMENT_TYPES, MARITAL_STATUS_OPTIONS, SEX_OPTIONS, resolveIdentity, type IdentityFields } from './person-identity.js';
import { formatRut } from '../common/validators/rut.util.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';
import { PayrollDataLoaderService } from '../payroll-data/payroll-data-loader.service.js';
import { IntegrationOutboxService } from '../integration/integration-outbox.service.js';

const currentAfpInclude = {
  afpAffiliations: {
    where: { status: 'ACTIVE' as const, effectiveTo: null },
    include: { afp: true },
    take: 1,
  },
  healthAffiliations: {
    where: { status: 'ACTIVE' as const, effectiveTo: null },
    include: { healthInstitution: true },
    take: 1,
  },
};

@Injectable()
export class EmployeesService {
  constructor(
    private prisma: PrismaService,
    private payrollData: PayrollDataLoaderService,
    private outbox: IntegrationOutboxService,
  ) {}

  options() {
    return { documentTypes: DOCUMENT_TYPES, sexes: SEX_OPTIONS, maritalStatuses: MARITAL_STATUS_OPTIONS };
  }

  /** Valida/normaliza la identidad e impide que dos personas compartan RUT. */
  private async identityFor(merged: IdentityFields, currentId?: string) {
    const identity = resolveIdentity(merged);
    if (identity.rut) {
      const duplicate = await this.prisma.employee.findFirst({
        where: { rut: identity.rut, ...(currentId ? { id: { not: currentId } } : {}) },
        select: { firstName: true, lastName: true },
      });
      if (duplicate) {
        throw new ConflictException(
          `Ya existe una persona registrada con el RUT ${formatRut(identity.rut)} (${duplicate.firstName} ${duplicate.lastName}).`,
        );
      }
    }
    return identity;
  }

  async create(dto: CreateEmployeeDto) {
    const identity = await this.identityFor(dto);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.employee.create({ data: { ...dto, ...identity } });
        await this.outbox.record(tx, { aggregateId: created.id, sourceType: 'EMPLOYEE', sourceTable: 'Employee', sourceId: created.id, operation: 'CREATE', version: created.updatedAt, payload: { fields: Object.keys(dto) } });
        return created;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  findAll() {
    // photoUrl es una imagen en base64 (potencialmente cientos de KB por
    // colaborador); se omite en el listado para no inflar la respuesta y
    // sólo se entrega completa en findOne() (ficha del colaborador).
    return this.prisma.employee.findMany({
      include: currentAfpInclude,
      omit: { photoUrl: true },
      orderBy: { lastName: 'asc' },
    });
  }

  async findOne(id: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id },
      include: {
        ...currentAfpInclude,
        pensionSavings: { include: { institution: true }, orderBy: { effectiveFrom: 'desc' } },
        contracts: { include: { position: { include: { department: true } } } },
      },
    });
    if (!employee) throw new NotFoundException('Empleado no encontrado');
    return employee;
  }

  async update(id: string, dto: UpdateEmployeeDto) {
    const current = await this.findOne(id);
    const touchesIdentity = dto.documentType !== undefined || dto.documentNumber !== undefined || dto.rut !== undefined;
    const identity = touchesIdentity
      ? await this.identityFor(
          {
            documentType: dto.documentType ?? current.documentType,
            documentNumber: dto.documentNumber ?? current.documentNumber,
            rut: dto.rut ?? current.rut,
          },
          id,
        )
      : {};
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.employee.update({ where: { id }, data: { ...dto, ...identity } });
        await this.outbox.record(tx, { aggregateId: id, sourceType: 'EMPLOYEE', sourceTable: 'Employee', sourceId: id, operation: 'UPDATE', version: updated.updatedAt, payload: { fields: Object.keys(dto) } });
        return updated;
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async remove(id: string) {
    await this.findOne(id);

    const [contracts, leaves, payslips, afpAffiliations, healthAffiliations, pensionSavings, user, addresses, phones] =
      await Promise.all([
        this.prisma.contract.count({ where: { employeeId: id } }),
        this.prisma.leave.count({ where: { employeeId: id } }),
        this.prisma.payrollResult.count({ where: { employeeId: id } }),
        this.prisma.employeeAfp.count({ where: { employeeId: id } }),
        this.prisma.healthAffiliation.count({ where: { employeeId: id } }),
        this.prisma.employeePensionSaving.count({ where: { employeeId: id } }),
        this.prisma.user.count({ where: { employeeId: id } }),
        this.prisma.employeeAddress.count({ where: { employeeId: id } }),
        this.prisma.employeePhone.count({ where: { employeeId: id } }),
      ]);

    const blockers: string[] = [];
    if (contracts > 0) blockers.push(`${contracts} contrato(s)`);
    if (leaves > 0) blockers.push(`${leaves} ausencia(s)`);
    if (payslips > 0) blockers.push(`${payslips} liquidación(es)`);
    if (afpAffiliations > 0) blockers.push(`${afpAffiliations} afiliación(es) AFP`);
    if (healthAffiliations > 0) blockers.push(`${healthAffiliations} afiliación(es) de salud`);
    if (pensionSavings > 0) blockers.push(`${pensionSavings} producto(s) de ahorro previsional`);
    if (user > 0) blockers.push('1 usuario del sistema asociado');
    if (addresses > 0) blockers.push(`${addresses} domicilio(s)`);
    if (phones > 0) blockers.push(`${phones} teléfono(s)`);

    if (blockers.length > 0) {
      throw new ConflictException(
        `No se puede eliminar el empleado porque tiene registros asociados que deben conservarse: ${blockers.join(', ')}. ` +
          'Elimina o reasigna esos registros primero para mantener la integridad de los datos.',
      );
    }

    // Sin otros registros, sus antecedentes de nómina derivados (p. ej. TRI.RUT) se
    // eliminan con él en la misma transacción.
    return this.prisma.$transaction(async (tx) => {
      await this.outbox.record(tx, { aggregateId: id, sourceType: 'EMPLOYEE', sourceTable: 'Employee', sourceId: id, operation: 'DELETE' });
      await this.payrollData.purgeDerived(tx, { employeeId: id });
      return tx.employee.delete({ where: { id } });
    });
  }
}
