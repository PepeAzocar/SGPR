import { BadRequestException } from '@nestjs/common';
import { checkRut } from '../common/validators/rut.util.js';

/**
 * Atributos que DEFINEN a la Persona. Las etiquetas viven en el backend para
 * que el frontend no codifique valores de dominio.
 *
 * Sexo: la columna `gender` registra el SEXO REGISTRAL (el consignado en el
 * documento de identidad), que es el que exigen los procesos previsionales.
 * La identidad de género no se modela en esta fase; el nombre social ya
 * existe como atributo propio (`socialName`).
 */
export const DOCUMENT_TYPES = [
  { value: 'CI', label: 'CI — Cédula de Identidad', chileanRun: true },
  { value: 'RUT', label: 'RUT', chileanRun: true },
  { value: 'PASAPORTE', label: 'Pasaporte', chileanRun: false },
  { value: 'DNI', label: 'DNI', chileanRun: false },
  { value: 'OTRO', label: 'Otro', chileanRun: false },
] as const;

export const SEX_OPTIONS = [
  { value: 'FEMALE', label: 'Femenino' },
  { value: 'MALE', label: 'Masculino' },
  { value: 'OTHER', label: 'Otro' },
  { value: 'UNSPECIFIED', label: 'No informado' },
] as const;

export const MARITAL_STATUS_OPTIONS = [
  { value: 'SINGLE', label: 'Soltero/a' },
  { value: 'MARRIED', label: 'Casado/a' },
  { value: 'CIVIL_UNION', label: 'Conviviente civil' },
  { value: 'DIVORCED', label: 'Divorciado/a' },
  { value: 'WIDOWED', label: 'Viudo/a' },
] as const;

export function isChileanRunDocument(documentType?: string | null): boolean {
  return DOCUMENT_TYPES.some((t) => t.value === documentType && t.chileanRun);
}

/** Valida y normaliza un RUT; lanza un error comprensible si es inconsistente. */
export function requireValidRut(input: string, fieldLabel = 'RUT'): string {
  const result = checkRut(input);
  if (result.valid) return result.normalized;
  if (result.reason === 'DV') {
    throw new BadRequestException(
      `El ${fieldLabel} ${input.trim()} no es válido: el dígito verificador no corresponde (según Módulo 11 debería ser ${result.expectedDv}).`,
    );
  }
  throw new BadRequestException(`El ${fieldLabel} "${input.trim()}" no tiene un formato válido. Ejemplo: 12.345.678-5`);
}

export interface IdentityFields {
  documentType?: string;
  documentNumber?: string;
  rut?: string | null;
}

/**
 * Regla autoritativa de identidad. Con CI/RUT chileno, el número de documento
 * ES el RUN: se valida por Módulo 11 y se guarda normalizado en documentNumber
 * y rut. Con otro documento, el RUT (opcional) también debe ser válido.
 */
export function resolveIdentity(merged: IdentityFields): { documentType: string; documentNumber: string; rut: string | null } {
  const documentType = (merged.documentType ?? '').trim().toUpperCase();
  if (!DOCUMENT_TYPES.some((t) => t.value === documentType)) {
    throw new BadRequestException(`Tipo de documento no válido: ${merged.documentType ?? '(vacío)'}`);
  }
  const documentNumber = (merged.documentNumber ?? '').trim();
  if (!documentNumber) throw new BadRequestException('El número de documento es obligatorio');

  if (isChileanRunDocument(documentType)) {
    const rut = requireValidRut(documentNumber, 'RUT/CI');
    return { documentType, documentNumber: rut, rut };
  }
  const rut = merged.rut?.trim() ? requireValidRut(merged.rut) : null;
  return { documentType, documentNumber, rut };
}
