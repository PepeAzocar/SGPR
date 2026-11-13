import { Prisma } from '../generated/prisma/client.js';
import type { PayrollDetailOrigin } from '../generated/prisma/enums.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import type { Day } from '../payroll-data/timeline.js';

export const Dec = Prisma.Decimal;
export type Decimal = Prisma.Decimal;

/** Contrato del colaborador dentro del proceso, con sus antecedentes al último día vigente del período. */
export interface CalcContract {
  contractId: string;
  from: Day;
  to: Day;
  values: Record<string, DataReading>;
}

/** Contexto de cálculo de UN colaborador en UN proceso (sus contratos se consolidan). */
export interface CalcContext {
  process: { id: string; legalEntityId: string; laborRegimeId: string; type: 'REGULAR' | 'CORRECTION' };
  laborRegime: { code: string; engineRegime: string | null };
  period: { payrollPeriodId: string; year: number; month: number; start: Day; end: Day };
  employeeId: string;
  contracts: CalcContract[];
  employee: Record<string, DataReading>;
  /** Corte de lectura de las Clases de Datos. */
  asOf: Date;
  /** Fase 14: simulación de una versión de concepto configurable (sin escribir resultados). */
  /** Simulación: una versión de concepto configurable o de procedimiento (PROC-001), sin persistir. */
  simulation?: { formulaId?: string; procedureVersionId?: string; /** SEQ-002: plan de secuencia candidato y versiones de fórmula no activas a incluir. */ sequencePlanId?: string; formulaIds?: string[] };
  /** Escenario hipotético sobre el cálculo legal completo (no persiste): régimen A/B propuesto por producto APV. */
  whatIf?: {
    apvRegime?: Record<string, 'A' | 'B'>;
    /** Elementos APV.* propuestos por producto (null = sin valor). */
    apv?: Record<string, Record<string, string | null>>;
    /** Antecedentes propuestos del colaborador (PRE.AFP, SAL.INSTITUCION, ...; null = sin valor). */
    employee?: Record<string, { kind: 'ref' | 'text' | 'numeric'; value: string } | null>;
    /** Novedades propuestas por contrato, solo en memoria (corrección masiva). */
    extraInputs?: Record<string, Array<{ conceptId: string; amount: string }>>;
  };
}

export interface OutLine {
  conceptCode: string;
  /** CT-02: el concepto integra la base de la semana corrida (art. 45), según su mantenedor. */
  weeklyRestBase?: boolean;
  /** CT-02: el concepto propone el código LRE 2102 (horas extraordinarias ingresadas como novedad o fórmula). */
  overtimeLike?: boolean;
  /** Para conceptos de imputaciones (HAB/DES) el concepto ya viene identificado. */
  conceptId?: string;
  amount: Decimal;
  contractId: string | null;
  origin: PayrollDetailOrigin;
  sourceRecordId?: string | null;
  /** Retención judicial: denominación del recibo y fotografía de la versión aplicada. */
  displayName?: string;
  judicial?: { resolutionId: string; version: number; ordered: Decimal; shortfall: Decimal };
  taxable?: boolean;
  pensionable?: boolean;
  healthTaxable?: boolean;
  unemploymentTaxable?: boolean;
  incomeTaxable?: boolean;
  /** C2: cotización de cargo del empleador (no integra totales ni líquido). */
  employerCost?: boolean;
  /** LM-5: línea informativa (días o subsidio referencial de licencia): no integra totales ni líquido. */
  informative?: boolean;
  // Trazabilidad del cálculo (detalle del cálculo / anexo de auditoría).
  dataItemCode?: string | null;
  dataRecordIds?: string[];
  base?: Decimal | null;
  rate?: Decimal | null;
  quantity?: Decimal | null;
  formula?: string | null;
  algorithmCode?: string;
  algorithmVersion?: number;
  parameters?: Array<{ code: string; id: string; version: number; scope?: string | null }>;
  /** Splitter: participación de cada segmento en el monto (base de la distribución contable). */
  segmentShares?: Array<{ segmentId: string; weight: Decimal }>;
}

export interface Totals {
  totalEarnings: Decimal;
  taxableEarnings: Decimal;
  nonTaxableEarnings: Decimal;
  totalDeductions: Decimal;
  totalLegalDeductions: Decimal;
  totalOtherDeductions: Decimal;
  totalTaxable: Decimal;
  totalPensionable: Decimal;
  totalHealthBase: Decimal;
  netAmount: Decimal;
}

export interface ContractSnapshot {
  contractId: string;
  isPrimary: boolean;
  staffCategoryId: string | null;
  costCenterId: string | null;
  departmentId: string | null;
  positionId: string | null;
  contractTypeId: string | null;
  baseSalary: Decimal;
  weeklyHours: Decimal | null;
  from: Day;
  to: Day;
}

export type Outcome =
  /** BIE-004: simulación de conceptos sin motor legal del régimen (nunca genera liquidación). */
  | { kind: 'CONCEPT_SIMULATION'; code: string; message: string; trace: Prisma.InputJsonValue; blocks?: string[] }
  | { kind: 'CALCULATED'; lines: OutLine[]; totals: Totals; contracts: ContractSnapshot[]; trace: Prisma.InputJsonValue; employerCost?: Decimal; blocks?: string[]; accumulators?: Array<{ code: string; kind: string; versionId: string; value: Decimal | null; detail: Record<string, unknown> }> }
  | { kind: 'NOT_CALCULATED'; code: string; message: string }
  | { kind: 'ERROR'; code: string; message: string };

/** Paso de cálculo de un colaborador: B6 lo orquesta; C1 lo implementa con el motor. */
export interface EmployeeCalculator {
  calculate(ctx: CalcContext): Promise<Outcome>;
}

export const EMPLOYEE_CALCULATOR = Symbol('EMPLOYEE_CALCULATOR');

export const ref = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'ref' ? (v[code].value.value as string) : null);
export const num = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'numeric' ? new Dec(v[code].value.value as string) : null);
export const text = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'text' ? (v[code].value.value as string) : null);
