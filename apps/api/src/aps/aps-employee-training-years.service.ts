import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmployerScopeService } from '../common/security/employer-scope.js';
import { assertPersonVisible } from '../common/security/person-visibility.js';
import { CreateApsEmployeeTrainingYearDto } from './dto/create-aps-employee-training-year.dto.js';
import { UpdateApsEmployeeTrainingYearDto } from './dto/update-aps-employee-training-year.dto.js';
import { CreateEmployeeApsTrainingDto } from './dto/create-employee-aps-training.dto.js';
import { UpdateEmployeeApsTrainingDto } from './dto/update-employee-aps-training.dto.js';
import { rethrowAsHttpError } from '../common/utils/prisma-error.util.js';

const employeeSelect = { id: true, firstName: true, lastName: true, secondLastName: true, rut: true };

const include = {
  employee: { select: employeeSelect },
  trainings: {
    where: { voidedAt: null },
    // FICHA-ACC: la institución capacitadora se incluye para la consulta desde la Ficha del Colaborador.
    include: { trainingActivity: { include: { trainingType: true, technicalLevel: true, institution: { select: { id: true, code: true, name: true } } } } },
    orderBy: { registrationDate: 'asc' as const },
  },
};

// Maestro-detalle: ApsEmployeeTrainingYear es el control anual (maestro);
// EmployeeApsTraining son los cursos tomados ese año (detalle) — ver
// docs/ley-19378-modelo-fisico.md sección 7.
@Injectable()
export class ApsEmployeeTrainingYearsService {
  constructor(private prisma: PrismaService, private readonly scope: EmployerScopeService) {}

  async create(dto: CreateApsEmployeeTrainingYearDto) {
    await assertPersonVisible(this.prisma, this.scope, dto.employeeId);
    try {
      return await this.prisma.apsEmployeeTrainingYear.create({ data: { employeeId: dto.employeeId, year: dto.year }, include });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async findAll(employeeId?: string) {
    // ACC-FIX: consulta de una persona (acceso Capacitación de la ficha): debe ser visible para el usuario.
    if (employeeId) await assertPersonVisible(this.prisma, this.scope, employeeId);
    return this.prisma.apsEmployeeTrainingYear.findMany({
      where: { voidedAt: null, ...(employeeId ? { employeeId } : {}) },
      include,
      orderBy: [{ employeeId: 'asc' }, { year: 'desc' }],
    });
  }

  async findOne(id: string) {
    const year = await this.prisma.apsEmployeeTrainingYear.findUnique({ where: { id }, include });
    if (!year) throw new NotFoundException('Control anual de capacitación no encontrado');
    // APS-01: sin acceso por id a personas fuera del alcance del usuario (IDOR).
    await assertPersonVisible(this.prisma, this.scope, year.employeeId);
    return year;
  }

  async update(id: string, _dto: UpdateApsEmployeeTrainingYearDto) {
    await this.findOne(id);
    throw new BadRequestException('APS-01: el libro anual de capacitación (puntajes, topes, excedentes y cierre) lo asienta el motor APS; no se digita');
  }

  /** APS-01 (F1-04): anulación lógica con motivo; nunca borrado físico. Solo si no tiene capacitación vigente. */
  async remove(id: string, reason: string, user: string) {
    const year = await this.findOne(id);
    if (year.trainings.length) throw new ConflictException('El control anual tiene capacitaciones vigentes: anúlelas primero (con motivo)');
    return this.prisma.apsEmployeeTrainingYear.update({ where: { id }, data: { voidedAt: new Date(), voidedBy: user, voidReason: reason.trim() } });
  }

  async addTraining(trainingYearId: string, dto: CreateEmployeeApsTrainingDto, user: string) {
    const year = await this.findOne(trainingYearId);
    if (year.closed) throw new ConflictException('El año de control está cerrado');
    try {
      return await this.prisma.employeeApsTraining.create({
        data: { ...dto, employeeId: year.employeeId, trainingYearId, registeredBy: user, status: 'REGISTERED' },
        include: { trainingActivity: true },
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  async updateTraining(trainingYearId: string, trainingId: string, dto: UpdateEmployeeApsTrainingDto) {
    await this.findOne(trainingYearId);
    const training = await this.prisma.employeeApsTraining.findUnique({ where: { id: trainingId } });
    if (!training || training.trainingYearId !== trainingYearId || training.voidedAt) {
      throw new NotFoundException('Curso no encontrado en este control anual');
    }
    if (training.status === 'RECOGNIZED' || training.technicalValidatedBy) {
      throw new ConflictException('APS-01: un antecedente validado o reconocido no se corrige; anúlelo con motivo y registre el correcto');
    }
    try {
      return await this.prisma.employeeApsTraining.update({
        where: { id: trainingId },
        data: dto,
        include: { trainingActivity: true },
      });
    } catch (err) {
      rethrowAsHttpError(err);
    }
  }

  /** APS-01 (F1-04): anulación lógica con motivo (el reconocido se anula por revisión formal en Carrera APS). */
  async removeTraining(trainingYearId: string, trainingId: string, reason: string, user: string) {
    await this.findOne(trainingYearId);
    const training = await this.prisma.employeeApsTraining.findUnique({ where: { id: trainingId } });
    if (!training || training.trainingYearId !== trainingYearId || training.voidedAt) {
      throw new NotFoundException('Curso no encontrado en este control anual');
    }
    if (training.status === 'RECOGNIZED') throw new ConflictException('Una capacitación reconocida se anula mediante revisión formal en Carrera APS');
    return this.prisma.employeeApsTraining.update({ where: { id: trainingId }, data: { voidedAt: new Date(), voidedBy: user, voidReason: reason.trim() } });
  }

  /** APS-01 (F1-04): las rutas DELETE antiguas responden con la instrucción de anular con motivo. */
  physicalDeleteRejected(): never {
    throw new BadRequestException('APS-01: los antecedentes APS no se eliminan físicamente; use la anulación con motivo (POST …/void)');
  }
}
