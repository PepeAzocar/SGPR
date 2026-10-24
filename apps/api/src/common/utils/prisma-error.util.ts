import { BadRequestException, ConflictException } from '@nestjs/common';

interface PrismaKnownError {
  code?: string;
  meta?: { driverAdapterError?: { cause?: { code?: string; message?: string } } };
}

/** Restricciones de PostgreSQL con mensaje propio (las define una migración, no Prisma). */
const CONSTRAINT_MESSAGES: Record<string, string> = {
  Contract_no_overlap_same_staff_category:
    'El colaborador ya tiene un contrato activo del mismo estamento con vigencia traslapada',
  Contract_date_range_check: 'La fecha de término del contrato no puede ser anterior a la fecha de inicio',
  LegalParameter_no_overlap_approved:
    'Ya existe una versión aprobada del parámetro con vigencia traslapada para el mismo ámbito',
  LegalParameter_effective_range_check: 'La vigencia hasta no puede ser anterior a la vigencia desde',
  LegalParameter_periodicity_shape_check: 'La vigencia no corresponde a la periodicidad del parámetro (diaria o mensual)',
  LegalParameter_example_not_approved_check: 'Un valor marcado como ejemplo no puede aprobarse',
  LegalParameter_approved_requires_source_check: 'Para aprobar se requiere la fuente oficial (nombre y URL o documento)',
  LegalParameter_lock_check: 'El bloqueo por cálculo definitivo debe quedar dentro de la vigencia aprobada',
  PayrollCalendar_windows_check: 'Las ventanas del calendario no son coherentes (hasta ≥ desde; la corrección no puede comenzar antes que el cálculo regular)',
  PayrollProcess_type_shape_check: 'El estado o la numeración no corresponden al tipo de proceso',
  PayrollProcess_closed_check: 'Un proceso cerrado debe registrar fecha y responsable del cierre',
  PayrollProcess_payment_lock_check: 'El bloqueo por pagos solo aplica a procesos calculados, aprobados o cerrados',
  PayrollDataRecord_no_overlap: 'Ya existe un antecedente vigente del mismo elemento y sujeto con vigencia traslapada',
  PayrollDataRecord_validity_check: 'La vigencia hasta del antecedente no puede ser anterior a la vigencia desde',
  PayrollDataRecord_single_value_check: 'Un antecedente de nómina registra exactamente un valor',
  PayrollDataRecord_sourceKey_current_key: 'Ya existe un antecedente vigente con la misma clave de origen',
  UnionAffiliation_no_duplicate: 'El contrato ya tiene una afiliación a esta organización con vigencia traslapada',
  UnionAffiliation_single_union: 'Un mismo empleo no puede afiliarse a más de un sindicato con vigencias traslapadas',
  UnionFee_no_overlap: 'Ya existe una cuota ordinaria vigente traslapada para esta organización',
  UnionFee_type_check: 'Cuota inválida: el valor debe ser positivo y un porcentaje (≤ 100) requiere su base',
  UnionBenefitRequirement_check: 'Requisito inválido: meses positivos y modalidad continua o acumulada',
};

/** Prefijos de los mensajes de los triggers de protección (migraciones B2, B3, B4 y ORG-01). */
const GUARD_PREFIXES = ['LEGAL_PARAMETER_GUARD: ', 'PAYROLL_GUARD: ', 'PAYROLL_DATA_GUARD: ', 'PAYMENT_GUARD: ', 'INTEGRATION_GUARD: ', 'ORG_GUARD: '];

function constraintMessage(dbMessage: string | undefined): string | undefined {
  return Object.entries(CONSTRAINT_MESSAGES).find(([name]) => dbMessage?.includes(name))?.[1];
}

/**
 * Traduce errores comunes de escritura de Prisma a respuestas HTTP claras.
 * P2003: viola una relación de llave foránea (ej. se envió un id que no existe).
 * P2002: viola una restricción de unicidad (ej. código o período duplicado).
 * 23P01 / 23514 (vía adaptador pg): viola una restricción de exclusión o CHECK.
 * Re-lanza cualquier otro error tal cual, para que el filtro global lo maneje.
 */
export function rethrowAsHttpError(err: unknown): never {
  const code = (err as PrismaKnownError)?.code;
  if (code === 'P2003') {
    throw new BadRequestException('Uno de los registros relacionados seleccionados no existe');
  }
  if (code === 'P2002') {
    throw new ConflictException('Ya existe un registro con ese mismo valor único (código, período, etc.)');
  }
  const cause = (err as PrismaKnownError)?.meta?.driverAdapterError?.cause;
  if (cause?.code === '23P01') {
    throw new ConflictException(constraintMessage(cause.message) ?? 'La vigencia se superpone con otro registro');
  }
  if (cause?.code === '23514') {
    throw new BadRequestException(constraintMessage(cause.message) ?? 'Los datos no cumplen una regla de integridad');
  }
  const prefix = cause?.code === 'P0001' ? GUARD_PREFIXES.find((p) => cause.message?.includes(p)) : undefined;
  if (prefix) {
    throw new ConflictException(cause!.message!.slice(cause!.message!.indexOf(prefix) + prefix.length));
  }
  throw err;
}

/**
 * Para delete(): P2003 en un delete significa que otros registros todavía
 * referencian esta fila (restricción RESTRICT), no que falte una relación.
 */
export function rethrowDeleteConflict(err: unknown, message: string): never {
  const code = (err as PrismaKnownError)?.code;
  if (code === 'P2003') {
    throw new ConflictException(message);
  }
  // Otras protecciones de la base (triggers, CHECK) se traducen igual que en las escrituras.
  rethrowAsHttpError(err);
}
