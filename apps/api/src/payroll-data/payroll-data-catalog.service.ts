import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { displayValue } from '../payroll-results/payroll-receipt.js';
import { referenceNames } from './reference-names.js';

const SCOPE_LABEL: Record<string, string> = { CONTRACT: 'Contrato', EMPLOYEE: 'Colaborador', LEGAL_ENTITY: 'Empleador (colectivo)' };
const ORIGIN_LABEL: Record<string, string> = {
  CONTRACT: 'Contrato', CONTRACT_ANNEX: 'Anexo de contrato', EMPLOYEE_EVENT: 'Evento del colaborador', AFP_AFFILIATION: 'Afiliación AFP', HEALTH_AFFILIATION: 'Afiliación de salud',
  BANK_ACCOUNT: 'Registro bancario', EMPLOYEE: 'Ficha del colaborador', LEGAL_ENTITY: 'Empleador', MANUAL: 'Carga manual', PENSION_SAVING: 'Ahorro previsional', LEAVE: 'Licencias', SUPPLEMENTAL: 'Antecedente complementario',
};
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * CD-001: consulta del repositorio único de Clases de Datos para el mantenedor: catálogo
 * (clases y elementos) y registros integrados por colaborador o empleador (con historia).
 */
@Injectable()
export class PayrollDataCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async catalog() {
    const [classes, counts, concepts] = await Promise.all([
      this.prisma.payrollDataClass.findMany({ orderBy: { sortOrder: 'asc' }, include: { items: { orderBy: { code: 'asc' } } } }),
      this.prisma.payrollDataRecord.groupBy({ by: ['dataItemId'], where: { supersededAt: null }, _count: { _all: true } }),
      this.prisma.payrollConcept.findMany({ where: { dataClassCode: { not: null } }, select: { code: true, name: true, dataClassCode: true, isActive: true } }),
    ]);
    const count = new Map(counts.map((c) => [c.dataItemId, c._count._all]));
    return classes.map((c) => ({
      code: c.code, name: c.name, nature: c.nature, source: c.source, isActive: c.isActive,
      concepts: concepts.filter((x) => x.dataClassCode === c.code).map((x) => ({ code: x.code, name: x.name, isActive: x.isActive })),
      items: c.items.map((i) => ({
        code: i.code, name: i.name, description: i.description, valueType: i.valueType, scope: SCOPE_LABEL[i.scope] ?? i.scope,
        storage: i.storage === 'COMMON' ? 'Registro de Clases de Datos' : `Estructura especializada (${i.referenceEntity})`,
        nature: i.nature, multiInstance: i.multiInstance, allowedValues: i.allowedValues, minValue: i.minValue?.toString() ?? null, maxValue: i.maxValue?.toString() ?? null,
        from: day(i.effectiveFrom), to: day(i.effectiveTo), isActive: i.isActive, activeRecords: count.get(i.id) ?? 0,
      })),
    }));
  }

  /** Registros integrados de un colaborador (y sus contratos) o colectivos de un empleador, legibles y con historia. */
  async records(q: { employeeId?: string; legalEntityId?: string; includeHistory?: boolean }) {
    if (!q.employeeId && !q.legalEntityId) throw new BadRequestException('Indique colaborador o empleador');
    const rows = await this.prisma.payrollDataRecord.findMany({
      where: {
        ...(q.employeeId ? { employeeId: q.employeeId } : { legalEntityId: q.legalEntityId, employeeId: null }),
        ...(q.includeHistory ? {} : { supersededAt: null }),
      },
      include: { dataItem: { select: { code: true, name: true, referenceEntity: true, dataClass: { select: { code: true, name: true } } } }, contract: { select: { contractNumber: true } } },
      orderBy: [{ dataItem: { code: 'asc' } }, { validFrom: 'asc' }, { recordedAt: 'asc' }],
    });
    const names = await referenceNames(this.prisma, [
      ...rows.filter((r) => r.refId && r.dataItem.referenceEntity).map((r) => ({ entity: r.dataItem.referenceEntity!, id: r.refId! })),
      ...rows.filter((r) => r.instanceKey && r.dataItem.code.startsWith('IND.')).map((r) => ({ entity: 'CostCenter', id: r.instanceKey! })),
    ]);
    return rows.map((r) => ({
      id: r.id, classCode: r.dataItem.dataClass.code, className: r.dataItem.dataClass.name, itemCode: r.dataItem.code, itemName: r.dataItem.name,
      contract: r.contract?.contractNumber ?? null,
      instance: r.instanceKey ? (r.dataItem.code.startsWith('IND.') ? names.get(`CostCenter|${r.instanceKey}`) ?? 'centro de costo' : r.dataItem.code.startsWith('APV.') || r.dataItem.code.startsWith('LIC.') ? 'registro' : r.instanceKey) : null,
      value: r.refId && r.dataItem.referenceEntity ? names.get(`${r.dataItem.referenceEntity}|${r.refId}`) ?? 'registro de referencia' : displayValue(r.dataItem.code, r),
      validFrom: day(r.validFrom), validTo: day(r.validTo), origin: ORIGIN_LABEL[r.origin] ?? r.origin, recordedAt: r.recordedAt, recordedBy: r.recordedBy,
      status: r.supersededAt ? 'Superado' : 'Vigente', supersededAt: r.supersededAt, supersedeReason: r.supersedeReason,
    }));
  }
}
