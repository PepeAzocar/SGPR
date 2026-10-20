import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Registros CONTROLADOS POR LA APLICACIÓN para el motor de Motivos de Eventos.
 * La configuración solo puede seleccionar claves de estos registros: nunca
 * URL, endpoint, SQL, JavaScript ni expresiones. Agregar una capacidad nueva
 * es un cambio de código revisado, no de configuración.
 */

export const FIELD_DATA_TYPES = {
  TEXT: 'Texto',
  LONG_TEXT: 'Texto largo',
  INTEGER: 'Entero',
  DECIMAL: 'Decimal',
  MONEY: 'Monto ($)',
  PERCENTAGE: 'Porcentaje',
  DATE: 'Fecha',
  BOOLEAN: 'Sí / No',
  CATALOG: 'Catálogo',
  ENTITY_REFERENCE: 'Entidad del sistema',
} as const;

export type FieldDataType = keyof typeof FIELD_DATA_TYPES;

export interface SourceOption {
  id: string;
  label: string;
  active: boolean;
}

interface DataSourceDef {
  label: string;
  kind: 'CATALOG' | 'ENTITY_REFERENCE';
  list(prisma: PrismaService): Promise<SourceOption[]>;
  find(prisma: PrismaService, id: string): Promise<SourceOption | null>;
}

/** Fuentes de datos referenciales disponibles (dominios reales de GPR). */
export const DATA_SOURCES: Record<string, DataSourceDef> = {
  COST_CENTER: {
    label: 'Centro de costo',
    kind: 'ENTITY_REFERENCE',
    list: async (p) =>
      (await p.costCenter.findMany({ orderBy: { code: 'asc' } })).map((c) => ({ id: c.id, label: `${c.code} — ${c.name}`, active: c.status === 'ACTIVE' })),
    find: async (p, id) => {
      const c = await p.costCenter.findUnique({ where: { id } });
      return c ? { id: c.id, label: `${c.code} — ${c.name}`, active: c.status === 'ACTIVE' } : null;
    },
  },
  POSITION: {
    label: 'Posición',
    kind: 'ENTITY_REFERENCE',
    list: async (p) =>
      (await p.position.findMany({ orderBy: { title: 'asc' } })).map((x) => ({
        id: x.id,
        label: x.code ? `${x.code} — ${x.title}` : x.title,
        active: x.status === 'ACTIVE',
      })),
    find: async (p, id) => {
      const x = await p.position.findUnique({ where: { id } });
      return x ? { id: x.id, label: x.code ? `${x.code} — ${x.title}` : x.title, active: x.status === 'ACTIVE' } : null;
    },
  },
  CARGO: {
    label: 'Cargo',
    kind: 'ENTITY_REFERENCE',
    list: async (p) =>
      (await p.cargo.findMany({ orderBy: { name: 'asc' } })).map((c) => ({ id: c.id, label: `${c.code} — ${c.name}`, active: c.status === 'ACTIVE' })),
    find: async (p, id) => {
      const c = await p.cargo.findUnique({ where: { id } });
      return c ? { id: c.id, label: `${c.code} — ${c.name}`, active: c.status === 'ACTIVE' } : null;
    },
  },
  LABOR_REGIME: {
    label: 'Régimen jurídico',
    kind: 'CATALOG',
    list: async (p) => (await p.laborRegime.findMany({ orderBy: { name: 'asc' } })).map((r) => ({ id: r.id, label: r.name, active: r.isActive })),
    find: async (p, id) => {
      const r = await p.laborRegime.findUnique({ where: { id } });
      return r ? { id: r.id, label: r.name, active: r.isActive } : null;
    },
  },
  CONTRACT_TYPE: {
    label: 'Tipo de contrato',
    kind: 'CATALOG',
    list: async (p) => (await p.contractType.findMany({ orderBy: { name: 'asc' } })).map((t) => ({ id: t.id, label: t.name, active: t.isActive })),
    find: async (p, id) => {
      const t = await p.contractType.findUnique({ where: { id } });
      return t ? { id: t.id, label: t.name, active: t.isActive } : null;
    },
  },
};

export interface ContractSnapshot {
  weeklyHours: number;
  baseSalary: unknown;
  costCenterId: string | null;
  costCenter?: { code: string; name: string } | null;
  positionId: string;
  position?: { code: string | null; title: string } | null;
}

export interface StateValue {
  value: string | null;
  referenceId: string | null;
  label: string | null;
}

interface ImputationTargetDef {
  label: string;
  dataTypes: FieldDataType[];
  dataSource?: string;
  /** Lectura del atributo base desde el Contrato (sin modificarlo). */
  readFromContract(contract: ContractSnapshot): StateValue;
}

/**
 * Atributos contractuales que un campo puede imputar. Estrategia única y
 * genérica: el valor imputado rige desde la fecha efectiva del acuerdo que lo
 * contiene y no reescribe el Contrato (ver EventReasonUsageService.effectiveContractState).
 */
export const IMPUTATION_TARGETS: Record<string, ImputationTargetDef> = {
  CONTRACT_WEEKLY_HOURS: {
    label: 'Horas semanales del contrato',
    dataTypes: ['INTEGER'],
    readFromContract: (c) => ({ value: String(c.weeklyHours), referenceId: null, label: `${c.weeklyHours} hrs` }),
  },
  CONTRACT_BASE_SALARY: {
    label: 'Sueldo base del contrato',
    dataTypes: ['MONEY'],
    readFromContract: (c) => ({ value: String(c.baseSalary), referenceId: null, label: `$${Number(c.baseSalary).toLocaleString('es-CL')}` }),
  },
  CONTRACT_COST_CENTER: {
    label: 'Centro de costo del contrato',
    dataTypes: ['ENTITY_REFERENCE'],
    dataSource: 'COST_CENTER',
    readFromContract: (c) => ({
      value: c.costCenterId,
      referenceId: c.costCenterId,
      label: c.costCenter ? `${c.costCenter.code} — ${c.costCenter.name}` : null,
    }),
  },
  CONTRACT_POSITION: {
    label: 'Posición del contrato',
    dataTypes: ['ENTITY_REFERENCE'],
    dataSource: 'POSITION',
    readFromContract: (c) => ({
      value: c.positionId,
      referenceId: c.positionId,
      label: c.position ? (c.position.code ? `${c.position.code} — ${c.position.title}` : c.position.title) : null,
    }),
  },
};

export const SCOPE_LABELS = {
  CONTRACT: 'Contratos',
  ANNEX: 'Anexos',
  CONTRACT_AND_ANNEX: 'Contratos y Anexos',
  SPECIAL_MODULE: 'Módulo especializado',
} as const;

export const MANAGEMENT_LABELS = {
  GENERAL: 'Gestión general',
  READ_ONLY: 'Solo lectura',
  SPECIAL_MODULE: 'Módulo especializado',
} as const;
