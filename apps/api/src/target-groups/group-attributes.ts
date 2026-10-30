/**
 * Motor parametrizable — antecedentes para evaluar criterios de grupos objetivo: lectura de
 * Clases de Datos (contrato, colaborador o segmento del Splitter) y atributos derivados
 * (antigüedad, unidades N1–N3, establecimiento, grado, licencias y novedades del período).
 * Solo se resuelven los elementos que los criterios usan.
 */
import type { PrismaService } from '../prisma/prisma.service.js';
import type { DataReading } from '../payroll-data/data-class-reader.service.js';
import { completedYears } from '../payroll-engine/ct-rules.js';
import { DERIVED_ATTRIBUTES, readingValue, type AttributeValue, type ValueType } from './criteria.js';

/** Lector mínimo (el real de Clases de Datos o el ficticio del simulador). */
export interface AttributeReader {
  instances(itemCode: string, subject: { contractId?: string; employeeId?: string }, from: string, to: string, asOf?: Date): Promise<Array<DataReading & { instanceKey: string | null }>>;
  payrollInputs(params: { contractId: string; payrollPeriodId: string; kind: 'HAB' | 'DES' }): Promise<unknown[]>;
}

export interface AttributeCatalog {
  types: Record<string, ValueType>;
  multiInstance: Set<string>;
  scope: Record<string, string>;
}

/** Catálogo de tipos: elementos activos de Clases de Datos + atributos derivados. */
export async function loadAttributeCatalog(prisma: PrismaService): Promise<AttributeCatalog> {
  const items = await prisma.payrollDataItem.findMany({ where: { isActive: true }, select: { code: true, valueType: true, multiInstance: true, scope: true } });
  const types: Record<string, ValueType> = Object.fromEntries(items.map((i) => [i.code, i.valueType as ValueType]));
  for (const [code, d] of Object.entries(DERIVED_ATTRIBUTES)) types[code] = d.valueType;
  return { types, multiInstance: new Set(items.filter((i) => i.multiInstance).map((i) => i.code)), scope: Object.fromEntries(items.map((i) => [i.code, i.scope])) };
}

/** Caché de datos maestros (unidades y posiciones) para los atributos derivados. */
export interface MasterCache { departments?: Map<string, { parentId: string | null; level: number }>; positions?: Map<string, { establishmentId: string | null; gradeId: string | null }> }

async function departments(prisma: PrismaService, cache: MasterCache) {
  cache.departments ??= new Map((await prisma.department.findMany({ select: { id: true, parentId: true, level: true } })).map((d) => [d.id, { parentId: d.parentId, level: d.level }]));
  return cache.departments;
}
async function positions(prisma: PrismaService, cache: MasterCache) {
  cache.positions ??= new Map((await prisma.position.findMany({ select: { id: true, establishmentId: true, gradeId: true } })).map((p) => [p.id, { establishmentId: p.establishmentId, gradeId: p.gradeId }]));
  return cache.positions;
}

const ref = (v: Record<string, DataReading>, code: string) => (v[code]?.value.kind === 'ref' ? (v[code].value.value as string) : null);

/**
 * Resuelve los elementos indicados para un contrato a una fecha (o en un segmento).
 * `values` = antecedentes del contrato (y del segmento, que prevalecen) + los del colaborador.
 */
export async function resolveAttributes(deps: { prisma: PrismaService; reader: AttributeReader; catalog: AttributeCatalog; cache: MasterCache }, input: {
  items: string[]; contractId: string; employeeId: string; values: Record<string, DataReading>; on: string; from: string; to: string; asOf?: Date; payrollPeriodId?: string | null;
}): Promise<Map<string, AttributeValue>> {
  const out = new Map<string, AttributeValue>();
  for (const item of new Set(input.items)) {
    if (item === 'DER.ANTIGUEDAD_ANIOS' || item === 'DER.ANTIGUEDAD_MESES') {
      const r = input.values['CTR.INICIO_RELACION'] ?? input.values['CTR.FECHA_INICIO'];
      if (!r) { out.set(item, undefined); continue; }
      const start = String(r.value.value).slice(0, 10);
      const years = completedYears(start, input.on);
      const [sy, sm, sd] = start.split('-').map(Number), [y, m, d] = input.on.split('-').map(Number);
      const months = (y - sy) * 12 + (m - sm) - (d < sd ? 1 : 0);
      out.set(item, { value: item === 'DER.ANTIGUEDAD_ANIOS' ? years : Math.max(0, months), recordId: r.recordId });
    } else if (item.startsWith('DER.UNIDAD_N')) {
      const level = Number(item.slice(-1));
      let id = ref(input.values, 'CTR.AREA');
      const map = await departments(deps.prisma, deps.cache);
      let found: string | null = null;
      for (let i = 0; id && i < 12; i++) { const dep = map.get(id); if (!dep) break; if (dep.level === level) { found = id; break; } id = dep.parentId; }
      out.set(item, found ? { value: found, recordId: input.values['CTR.AREA']?.recordId } : undefined);
    } else if (item === 'DER.ESTABLECIMIENTO' || item === 'DER.GRADO') {
      const pos = ref(input.values, 'CTR.POSICION');
      const p = pos ? (await positions(deps.prisma, deps.cache)).get(pos) : undefined;
      const v = p ? (item === 'DER.ESTABLECIMIENTO' ? p.establishmentId : p.gradeId) : null;
      out.set(item, v ? { value: v, recordId: input.values['CTR.POSICION']?.recordId } : undefined);
    } else if (item === 'DER.TIENE_LICENCIA') {
      const rows = await deps.reader.instances('LIC.MEDICA', { contractId: input.contractId }, input.from, input.to, input.asOf);
      out.set(item, { value: rows.length > 0, recordId: rows[0]?.recordId ?? null });
    } else if (item === 'DER.TIENE_NOVEDAD_HAB' || item === 'DER.TIENE_NOVEDAD_DES') {
      if (!input.payrollPeriodId) { out.set(item, undefined); continue; }
      const rows = await deps.reader.payrollInputs({ contractId: input.contractId, payrollPeriodId: input.payrollPeriodId, kind: item.endsWith('HAB') ? 'HAB' : 'DES' });
      out.set(item, { value: rows.length > 0 });
    } else if (deps.catalog.multiInstance.has(item)) {
      const subject = deps.catalog.scope[item] === 'CONTRACT' ? { contractId: input.contractId } : { employeeId: input.employeeId };
      const rows = await deps.reader.instances(item, subject, input.from, input.to, input.asOf).catch(() => []);
      out.set(item, rows.length ? { value: rows.length === 1 ? (rows[0].value.value as string | number | boolean) : rows.length, recordId: rows[0].recordId } : undefined);
    } else {
      out.set(item, readingValue(input.values[item]));
    }
  }
  return out;
}
