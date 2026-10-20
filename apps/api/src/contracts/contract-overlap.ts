import { dayOf } from './agreement-validity.js';

/**
 * Regla D10: un colaborador no puede tener dos contratos activos del mismo
 * estamento con vigencias traslapadas. Contratos de estamentos distintos
 * pueden coexistir y los contratos sucesivos son válidos (el siguiente debe
 * comenzar al menos un día después del término del anterior).
 *
 * Las fechas se comparan como días calendario, ambos extremos inclusivos, y
 * un término NULL es vigencia abierta. La base de datos aplica la misma regla
 * con la restricción "Contract_no_overlap_same_staff_category".
 */
export interface ContractPeriod {
  id?: string;
  employeeId: string;
  staffCategoryId: string;
  startDate: Date;
  endDate: Date | null;
  isActive: boolean;
}

const OPEN_END = '9999-12-31';

export function periodsOverlap(a: Pick<ContractPeriod, 'startDate' | 'endDate'>, b: Pick<ContractPeriod, 'startDate' | 'endDate'>): boolean {
  const aEnd = a.endDate ? dayOf(a.endDate) : OPEN_END;
  const bEnd = b.endDate ? dayOf(b.endDate) : OPEN_END;
  return dayOf(a.startDate) <= bEnd && dayOf(b.startDate) <= aEnd;
}

/** Contrato existente que impide registrar el candidato, o null si no hay conflicto. */
export function findOverlappingContract<T extends ContractPeriod>(candidate: ContractPeriod, existing: T[]): T | null {
  if (!candidate.isActive) return null;
  return (
    existing.find(
      (c) =>
        c.id !== candidate.id &&
        c.isActive &&
        c.employeeId === candidate.employeeId &&
        c.staffCategoryId === candidate.staffCategoryId &&
        periodsOverlap(c, candidate),
    ) ?? null
  );
}
