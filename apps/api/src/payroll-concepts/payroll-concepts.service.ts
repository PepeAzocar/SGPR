import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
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

  async create(dto: CreatePayrollConceptDto, actingUserEmail: string) {
    if (dto.isSystem || (SYSTEM_CONCEPT_CODES as readonly string[]).includes(dto.code)) throw new BadRequestException(`${dto.code} es un concepto legal del sistema: lo crea y calcula el motor`);
    await this.assertCoherent(dto);
    this.assertPeriodicity(dto.type, dto.category, dto.periodicity);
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
    await this.assertCoherent({ ...current, ...dto } as Partial<CreatePayrollConceptDto>);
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

  async remove(id: string) {
    await this.findOne(id);
    return this.prisma.payrollConcept.update({ where: { id }, data: { isActive: false } });
  }
}
