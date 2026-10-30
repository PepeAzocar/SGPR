/**
 * Fase 14 — Catálogo de consultas especializadas a Clases de Datos.
 *
 * Funciones reutilizables por las fórmulas y condiciones del operador. Consultan SOLO
 * los registros integrados en Clases de Datos (una instantánea leída por DataClassReader
 * al instante de corte del cálculo), nunca tablas operativas de Gestión de Personas.
 * Los catálogos organizacionales (códigos de régimen y de centro de costo) se usan solo
 * para traducir el código que escribe el operador.
 *
 * Tres resultados posibles: un valor válido; un valor que no cumple la condición (0 o el
 * código distinto); o NO VERIFICABLE (NotVerifiableError), cuando falta o es inconsistente
 * la información requerida. La ausencia de información no se interpreta como 0 ni falso,
 * salvo la regla explícita de las clases de eventos integradas automáticamente
 * (licencias médicas), documentada en cada función.
 */
import { NotVerifiableError, type ExternalFunction, type FormulaValue } from '../payroll-formulas/formula-engine.js';
import { commercialDays, completedYears } from './ct-rules.js';

export type Day = string; // AAAA-MM-DD
export type Period = string; // AAAA-MM

/** Registro integrado de la instantánea (Clases de Datos). */
export interface SnapshotRecord {
  recordId: string;
  itemCode: string;
  contractId: string | null;
  legalEntityId: string | null;
  instanceKey: string | null;
  validFrom: Day;
  validTo: Day | null;
  value: string | number | boolean | null;
}

export interface DataSnapshot {
  records: SnapshotRecord[];
  /** Catálogos organizacionales para traducir códigos: id → código. */
  laborRegimeCodes: Record<string, string>;
  costCenterCodes: Record<string, string>;
  /** PROC-002: tipos de contrato id → código (para TIPO_CONTRATO). */
  contractTypeCodes?: Record<string, string>;
  /** BIE-001: tablas de factores de bienios ACTIVAS (configuración de Nómina, no Gestión de Personas). */
  bienniumFactors?: BienniumFactorVersion[];
}

export interface BienniumFactorVersion { id: string; regimeCode: string; version: number; from: Day; to: Day | null; factors: Record<number, string> }

export interface FunctionCallTrace {
  function: string;
  args: FormulaValue[];
  result: FormulaValue | 'NO VERIFICABLE';
  reason?: string;
  records: Array<{ recordId: string; itemCode: string; value: SnapshotRecord['value']; validFrom: Day; validTo: Day | null }>;
  /** Tablas de configuración consultadas (p. ej. factores de bienios). */
  tables?: Array<{ table: string; id: string; version: number; key: string; value: string }>;
}

type ParamType = 'FECHA' | 'PERIODO' | 'CODIGO';
export interface DataFunctionDef {
  code: string;
  description: string;
  dataClass: string;
  params: Array<{ name: string; type: ParamType }>;
  result: 'BOOLEANO' | 'NUMERO' | 'MONTO' | 'CODIGO' | 'PORCENTAJE';
  temporal: string;
  validations: string;
  missing: string;
}

const EVENT_ZERO = 'Clase de eventos integrada automáticamente (módulo de Ausencias): sin licencias integradas en el período el resultado es 0';
const NV_MISSING = 'Sin el antecedente integrado: NO VERIFICABLE (nunca 0 ni falso)';

/** Catálogo (metadatos que muestra el editor asistido y el mantenedor). */
export const DATA_FUNCTIONS: DataFunctionDef[] = [
  { code: 'CONTRATO_VIGENTE', description: 'Indica si el colaborador tiene un contrato vigente a la fecha', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'BOOLEANO', temporal: 'Vigencia del contrato (inicio y término) a la fecha', validations: 'Fecha AAAA-MM-DD dentro de la ventana del cálculo', missing: NV_MISSING },
  { code: 'REGIMEN_JURIDICO', description: 'Código del régimen jurídico del contrato vigente a la fecha', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'CODIGO', temporal: 'Régimen vigente a la fecha', validations: 'Requiere un contrato vigente a la fecha', missing: NV_MISSING },
  { code: 'PERTENECE_CC', description: 'Indica si algún contrato vigente a la fecha pertenece al centro de costo', dataClass: 'CTR', params: [{ name: 'codigo', type: 'CODIGO' }, { name: 'fecha', type: 'FECHA' }], result: 'BOOLEANO', temporal: 'Centro de costo vigente a la fecha', validations: 'Código de centro de costo existente', missing: NV_MISSING },
  { code: 'SUELDO_BASE', description: 'Sueldo base mensual pactado del contrato vigente a la fecha', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'MONTO', temporal: 'Sueldo vigente a la fecha', validations: 'Requiere un contrato vigente con sueldo', missing: NV_MISSING },
  { code: 'DIAS_CONTRATO', description: 'Días del mes comercial (30) con contrato vigente en el período', dataClass: 'CTR', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Intersección de la vigencia del contrato con el período (mes comercial)', validations: 'Período AAAA-MM', missing: NV_MISSING },
  { code: 'DIAS_LICENCIA', description: 'Días de licencia médica dentro del período', dataClass: 'LIC', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Días calendario de cada licencia comprendidos en el período', validations: 'Período AAAA-MM', missing: EVENT_ZERO },
  { code: 'TIENE_LICENCIA', description: 'Indica si registra licencia médica en el período', dataClass: 'LIC', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'BOOLEANO', temporal: 'Alguna licencia comprendida en el período', validations: 'Período AAAA-MM', missing: EVENT_ZERO },
  { code: 'MINUTOS_ATRASO', description: 'Minutos de atraso declarados en el período', dataClass: 'ASI', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Declaración mensual de asistencia de cada contrato vigente en el período', validations: 'Período AAAA-MM; todos los contratos vigentes con declaración', missing: NV_MISSING },
  { code: 'DIAS_AUSENCIA', description: 'Días de ausencia declarados en el período', dataClass: 'ASI', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Declaración mensual de asistencia', validations: 'Período AAAA-MM; todos los contratos vigentes con declaración', missing: NV_MISSING },
  { code: 'HORAS_EXTRA', description: 'Horas extraordinarias declaradas en el período', dataClass: 'ASI', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Declaración mensual de asistencia', validations: 'Período AAAA-MM; todos los contratos vigentes con declaración', missing: NV_MISSING },
  { code: 'DIAS_TRABAJADOS', description: 'Días del mes comercial con contrato, menos ausencias y licencias del período', dataClass: 'CTR, ASI, LIC', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'DIAS_CONTRATO − DIAS_AUSENCIA − DIAS_LICENCIA (mínimo 0)', validations: 'Requiere la declaración de ausencias del período', missing: NV_MISSING },
  { code: 'BIENIOS_RECONOCIDOS', description: 'Bienios completos reconocidos a la fecha (Control de Bienios, todas las instituciones)', dataClass: 'BIE', params: [{ name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Tramo de bienios vigente a la fecha (el siguiente bienio rige desde su cumplimiento)', validations: 'Fecha AAAA-MM-DD', missing: NV_MISSING },
  { code: 'FACTOR_BIENIOS', description: 'Factor de bienios del régimen jurídico para los bienios reconocidos a la fecha (tabla de factores vigente)', dataClass: 'BIE, CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Régimen y tramo de bienios vigentes a la fecha; versión ACTIVA de la tabla de factores que cubre la fecha', validations: 'Requiere contrato vigente, bienios integrados y tabla de factores activa para el régimen (posición máxima 15)', missing: NV_MISSING },
  { code: 'TIPO_CONTRATO', description: 'Código del tipo de contrato del contrato evaluado a la fecha (p. ej. INDEFINIDO, PLAZO_FIJO)', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'CODIGO', temporal: 'Tipo de contrato vigente a la fecha', validations: 'Requiere un contrato vigente con tipo integrado', missing: NV_MISSING },
  { code: 'ANTIGUEDAD_ANOS', description: 'Años completos desde el inicio del contrato evaluado hasta la fecha', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Desde CTR.FECHA_INICIO hasta la fecha (años cumplidos)', validations: 'Requiere un contrato vigente con fecha de inicio', missing: NV_MISSING },
  { code: 'ANTIGUEDAD_RELACION_ANOS', description: 'Años completos de la relación laboral del contrato evaluado (CTR.INICIO_RELACION; sin integrar, desde el inicio del contrato)', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Desde el inicio de la relación laboral hasta la fecha', validations: 'Requiere un contrato vigente; no es antigüedad reconocida ni cotizaciones enteradas', missing: NV_MISSING },
  { code: 'CONTINUIDAD_RELACION', description: 'Continuidad de la relación laboral del contrato evaluado: NUEVA, CONTINUA, NO_ACREDITADA o NO_INTEGRADA', dataClass: 'CTR', params: [{ name: 'fecha', type: 'FECHA' }], result: 'CODIGO', temporal: 'Antecedente del contrato vigente a la fecha', validations: 'Requiere un contrato vigente', missing: 'Sin antecedente integrado: NO_INTEGRADA' },
  { code: 'CARGAS_RECONOCIDAS', description: 'Cargas familiares reconocidas a la fecha', dataClass: 'AFA', params: [{ name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Reconocimiento vigente a la fecha', validations: 'Fecha AAAA-MM-DD', missing: NV_MISSING },
  { code: 'HORAS_CAPACITACION', description: 'Horas de capacitación registradas en el período', dataClass: 'CAP', params: [{ name: 'periodo', type: 'PERIODO' }], result: 'NUMERO', temporal: 'Cursos cuya vigencia intersecta el período', validations: 'Período AAAA-MM', missing: NV_MISSING },
  { code: 'CURSO_APROBADO', description: 'Indica si el curso fue aprobado en el período', dataClass: 'CAP', params: [{ name: 'codigo', type: 'CODIGO' }, { name: 'periodo', type: 'PERIODO' }], result: 'BOOLEANO', temporal: 'Registro del curso cuya vigencia intersecta el período', validations: 'Código del curso', missing: NV_MISSING },
  { code: 'REDUCCION_RECLAMOS', description: 'Disminución porcentual de reclamos del centro de costo respecto del mes anterior', dataClass: 'IND', params: [{ name: 'centro_costo', type: 'CODIGO' }, { name: 'periodo', type: 'PERIODO' }], result: 'PORCENTAJE', temporal: '(reclamos del mes anterior − reclamos del período) / reclamos del mes anterior × 100', validations: 'Centro de costo existente; requiere ambos meses y reclamos del mes anterior mayores que 0', missing: NV_MISSING },
  { code: 'VALOR_DATO', description: 'Valor de cualquier elemento común de Clases de Datos del contrato evaluado (o del colaborador) vigente a la fecha', dataClass: 'Catálogo de Clases de Datos', params: [{ name: 'elemento', type: 'CODIGO' }, { name: 'fecha', type: 'FECHA' }], result: 'NUMERO', temporal: 'Registro vigente a la fecha según lo conocido al corte del cálculo', validations: 'Elemento del catálogo (p. ej. CTR.JORNADA_SEMANAL); números y montos como número, lógicos como 1/0, códigos como texto', missing: NV_MISSING },
];

export const DATA_FUNCTION_CODES = new Set(DATA_FUNCTIONS.map((f) => f.code));

/** Palabras temporales disponibles como argumentos (se resuelven con el período del cálculo). */
export const TEMPORAL_VARIABLES: Record<string, string> = {
  PERIODO: 'Período del cálculo (AAAA-MM)',
  PERIODO_ANTERIOR: 'Mes anterior al período del cálculo (AAAA-MM)',
  INICIO_PERIODO: 'Primer día del período (AAAA-MM-DD)',
  FIN_PERIODO: 'Último día del período (AAAA-MM-DD)',
};

export function temporalValues(period: Period): Record<string, string> {
  const [y, m] = period.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1));
  return {
    PERIODO: period,
    PERIODO_ANTERIOR: `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`,
    INICIO_PERIODO: `${period}-01`,
    FIN_PERIODO: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10),
  };
}

const periodRange = (p: Period): [Day, Day] => {
  if (!/^\d{4}-\d{2}$/.test(p)) throw new NotVerifiableError('PERIODO', `Período inválido '${p}' (se espera AAAA-MM)`);
  const [y, m] = p.split('-').map(Number);
  return [`${p}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)];
};
const asDay = (v: FormulaValue, fn: string): Day => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new NotVerifiableError(fn, `${fn}: fecha inválida '${v}' (se espera AAAA-MM-DD o FIN_PERIODO)`);
  return v;
};
const asPeriod = (v: FormulaValue, fn: string): Period => {
  if (typeof v !== 'string') throw new NotVerifiableError(fn, `${fn}: período inválido '${v}' (se espera AAAA-MM o PERIODO)`);
  periodRange(v);
  return v;
};
const covers = (r: SnapshotRecord, d: Day) => r.validFrom <= d && (r.validTo === null || r.validTo >= d);
const overlapDays = (r: SnapshotRecord, from: Day, to: Day) => {
  const a = r.validFrom > from ? r.validFrom : from;
  const b = r.validTo === null || r.validTo > to ? to : r.validTo;
  return a > b ? 0 : Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
};

/**
 * Implementación de las funciones sobre una instantánea. `trace` recibe cada llamada con
 * su resultado (o NO VERIFICABLE y el motivo) y los registros consultados.
 * `focus.contractId` (BIE-004): contrato evaluado por el motor; las funciones propias de un
 * contrato (régimen, sueldo base, factor de bienios) lo usan en lugar del contrato principal.
 */
export function bindDataFunctions(snap: DataSnapshot, trace: FunctionCallTrace[], focus: { contractId?: string | null } = {}): Record<string, ExternalFunction> {
  const of = (code: string) => snap.records.filter((r) => r.itemCode === code);
  const byContract = (code: string, contractId: string | null) => of(code).filter((r) => r.contractId === contractId);
  const contracts = () => [...new Set(of('CTR.FECHA_INICIO').map((r) => r.contractId!))];
  const contractRange = (cid: string): [Day, Day | null] | null => {
    const start = byContract('CTR.FECHA_INICIO', cid)[0];
    if (!start) return null;
    const end = byContract('CTR.FECHA_TERMINO', cid)[0];
    return [String(start.value), end ? String(end.value) : null];
  };
  const vigentAt = (d: Day) => contracts().filter((c) => { const r = contractRange(c); return r && r[0] <= d && (r[1] === null || r[1] >= d); });
  const vigentIn = (from: Day, to: Day) => contracts().filter((c) => { const r = contractRange(c); return r && r[0] <= to && (r[1] === null || r[1] >= from); });

  const wrap = (code: string, impl: (args: FormulaValue[], used: SnapshotRecord[], entry: FunctionCallTrace) => FormulaValue): ExternalFunction => (args) => {
    const def = DATA_FUNCTIONS.find((f) => f.code === code)!;
    const used: SnapshotRecord[] = [];
    const entry: FunctionCallTrace = { function: code, args, result: 'NO VERIFICABLE', records: [] };
    trace.push(entry);
    try {
      if (args.length !== def.params.length) throw new NotVerifiableError(code, `${code} requiere ${def.params.length} argumento(s): ${def.params.map((p) => p.name).join(', ')}`);
      const v = impl(args, used, entry);
      entry.result = v;
      return v;
    } catch (err) {
      if (err instanceof NotVerifiableError) entry.reason = err.message;
      throw err;
    } finally {
      entry.records = used.map((r) => ({ recordId: r.recordId, itemCode: r.itemCode, value: r.value, validFrom: r.validFrom, validTo: r.validTo }));
    }
  };
  const nv = (code: string, msg: string) => new NotVerifiableError(code, `${code}: ${msg}`);
  const startRecs = (cids: string[], used: SnapshotRecord[]) => cids.forEach((c) => used.push(...byContract('CTR.FECHA_INICIO', c), ...byContract('CTR.FECHA_TERMINO', c)));
  const primaryAt = (d: Day, code: string, used: SnapshotRecord[]) => {
    const cids = vigentAt(d).sort((a, b) => (contractRange(a)![0] < contractRange(b)![0] ? -1 : 1));
    startRecs(cids, used);
    if (!cids.length) throw nv(code, `sin contrato vigente al ${d} en Clases de Datos`);
    return cids[0];
  };
  /** Contrato de la consulta: el evaluado (si está vigente a la fecha) o el principal. */
  const contractAt = (d: Day, code: string, used: SnapshotRecord[]) => {
    if (!focus.contractId) return primaryAt(d, code, used);
    startRecs([focus.contractId], used);
    if (!vigentAt(d).includes(focus.contractId)) throw nv(code, `el contrato evaluado no está vigente al ${d} en Clases de Datos`);
    return focus.contractId;
  };
  const contractValueAt = (item: string, cid: string, d: Day, code: string, used: SnapshotRecord[]) => {
    const r = byContract(item, cid).find((x) => covers(x, d));
    if (!r) throw nv(code, `sin ${item} vigente al ${d} para el contrato`);
    used.push(r);
    return r;
  };
  const declared = (item: string, code: string, p: Period, used: SnapshotRecord[]) => {
    const [from, to] = periodRange(p);
    const cids = vigentIn(from, to);
    if (!cids.length) throw nv(code, `sin contrato vigente en ${p}`);
    let total = 0;
    for (const c of cids) {
      const r = byContract(item, c).find((x) => x.validFrom === from);
      if (!r) throw nv(code, `sin declaración ${item} del período ${p} para un contrato vigente`);
      used.push(r);
      total += Number(r.value);
    }
    return total;
  };
  const licDays = (p: Period, used: SnapshotRecord[]) => {
    const [from, to] = periodRange(p);
    return of('LIC.LICENCIA_MEDICA').reduce((s, r) => { const d = overlapDays(r, from, to); if (d) used.push(r); return s + d; }, 0);
  };
  const ccId = (codeArg: FormulaValue, fn: string) => {
    const id = Object.entries(snap.costCenterCodes).find(([, c]) => c === String(codeArg))?.[0];
    if (!id) throw nv(fn, `centro de costo '${codeArg}' inexistente`);
    return id;
  };

  return {
    CONTRATO_VIGENTE: wrap('CONTRATO_VIGENTE', ([d], used) => {
      const day = asDay(d, 'CONTRATO_VIGENTE');
      if (!contracts().length) throw nv('CONTRATO_VIGENTE', 'sin contratos integrados en Clases de Datos');
      const v = vigentAt(day);
      startRecs(contracts(), used);
      return v.length ? 1 : 0;
    }),
    REGIMEN_JURIDICO: wrap('REGIMEN_JURIDICO', ([d], used) => {
      const day = asDay(d, 'REGIMEN_JURIDICO');
      const r = contractValueAt('CTR.REGIMEN', contractAt(day, 'REGIMEN_JURIDICO', used), day, 'REGIMEN_JURIDICO', used);
      const code = snap.laborRegimeCodes[String(r.value)];
      if (!code) throw nv('REGIMEN_JURIDICO', 'régimen referido inexistente en el catálogo');
      return code;
    }),
    PERTENECE_CC: wrap('PERTENECE_CC', ([c, d], used) => {
      const day = asDay(d, 'PERTENECE_CC');
      const id = ccId(c, 'PERTENECE_CC');
      const cids = vigentAt(day);
      startRecs(cids, used);
      if (!cids.length) throw nv('PERTENECE_CC', `sin contrato vigente al ${day}`);
      const recs = cids.map((cid) => byContract('CTR.CENTRO_COSTO', cid).find((x) => covers(x, day)));
      if (recs.some((x) => !x)) throw nv('PERTENECE_CC', `un contrato vigente no tiene centro de costo integrado al ${day}`);
      used.push(...(recs as SnapshotRecord[]));
      return recs.some((x) => String(x!.value) === id) ? 1 : 0;
    }),
    SUELDO_BASE: wrap('SUELDO_BASE', ([d], used) => {
      const day = asDay(d, 'SUELDO_BASE');
      return Number(contractValueAt('CTR.SUELDO_BASE', contractAt(day, 'SUELDO_BASE', used), day, 'SUELDO_BASE', used).value);
    }),
    DIAS_CONTRATO: wrap('DIAS_CONTRATO', ([p], used) => {
      const [from, to] = periodRange(asPeriod(p, 'DIAS_CONTRATO'));
      const cids = vigentIn(from, to);
      startRecs(contracts(), used);
      if (!contracts().length) throw nv('DIAS_CONTRATO', 'sin contratos integrados en Clases de Datos');
      return Math.min(30, Math.max(0, ...cids.map((c) => { const [s, e] = contractRange(c)!; return commercialDays(s > from ? s : from, e === null || e > to ? to : e); })));
    }),
    DIAS_LICENCIA: wrap('DIAS_LICENCIA', ([p], used) => licDays(asPeriod(p, 'DIAS_LICENCIA'), used)),
    TIENE_LICENCIA: wrap('TIENE_LICENCIA', ([p], used) => (licDays(asPeriod(p, 'TIENE_LICENCIA'), used) > 0 ? 1 : 0)),
    MINUTOS_ATRASO: wrap('MINUTOS_ATRASO', ([p], used) => declared('ASI.MINUTOS_ATRASO', 'MINUTOS_ATRASO', asPeriod(p, 'MINUTOS_ATRASO'), used)),
    DIAS_AUSENCIA: wrap('DIAS_AUSENCIA', ([p], used) => declared('ASI.DIAS_AUSENCIA', 'DIAS_AUSENCIA', asPeriod(p, 'DIAS_AUSENCIA'), used)),
    HORAS_EXTRA: wrap('HORAS_EXTRA', ([p], used) => declared('ASI.HORAS_EXTRA', 'HORAS_EXTRA', asPeriod(p, 'HORAS_EXTRA'), used)),
    DIAS_TRABAJADOS: wrap('DIAS_TRABAJADOS', ([p], used) => {
      const per = asPeriod(p, 'DIAS_TRABAJADOS');
      const [from, to] = periodRange(per);
      const cids = vigentIn(from, to);
      startRecs(contracts(), used);
      if (!cids.length) throw nv('DIAS_TRABAJADOS', `sin contrato vigente en ${per}`);
      const dias = Math.min(30, Math.max(...cids.map((c) => { const [s, e] = contractRange(c)!; return commercialDays(s > from ? s : from, e === null || e > to ? to : e); })));
      return Math.max(0, dias - declared('ASI.DIAS_AUSENCIA', 'DIAS_TRABAJADOS', per, used) - licDays(per, used));
    }),
    BIENIOS_RECONOCIDOS: wrap('BIENIOS_RECONOCIDOS', ([d], used) => {
      const day = asDay(d, 'BIENIOS_RECONOCIDOS');
      const r = of('BIE.BIENIOS').find((x) => covers(x, day));
      if (!r) throw nv('BIENIOS_RECONOCIDOS', `sin bienios integrados al ${day}`);
      used.push(r);
      return Number(r.value);
    }),
    FACTOR_BIENIOS: wrap('FACTOR_BIENIOS', ([d], used, entry) => {
      const day = asDay(d, 'FACTOR_BIENIOS');
      const reg = contractValueAt('CTR.REGIMEN', contractAt(day, 'FACTOR_BIENIOS', used), day, 'FACTOR_BIENIOS', used);
      const regime = snap.laborRegimeCodes[String(reg.value)];
      if (!regime) throw nv('FACTOR_BIENIOS', 'régimen referido inexistente en el catálogo');
      const b = of('BIE.BIENIOS').find((x) => covers(x, day));
      if (!b) throw nv('FACTOR_BIENIOS', `sin bienios integrados al ${day}`);
      used.push(b);
      const t = (snap.bienniumFactors ?? []).find((x) => x.regimeCode === regime && x.from <= day && (x.to === null || x.to >= day));
      if (!t) throw nv('FACTOR_BIENIOS', `sin tabla de factores de bienios activa para ${regime} al ${day}`);
      const position = Math.min(15, Math.max(0, Math.trunc(Number(b.value))));
      const factor = t.factors[position];
      if (factor === undefined) throw nv('FACTOR_BIENIOS', `la tabla v${t.version} de ${regime} no tiene la posición ${position}`);
      entry.tables = [{ table: `FACTOR_BIENIOS:${regime}`, id: t.id, version: t.version, key: String(position), value: factor }];
      return Number(factor);
    }),
    TIPO_CONTRATO: wrap('TIPO_CONTRATO', ([d], used) => {
      const day = asDay(d, 'TIPO_CONTRATO');
      const r = contractValueAt('CTR.CALIDAD', contractAt(day, 'TIPO_CONTRATO', used), day, 'TIPO_CONTRATO', used);
      const code = snap.contractTypeCodes?.[String(r.value)];
      if (!code) throw nv('TIPO_CONTRATO', 'tipo de contrato referido inexistente en el catálogo');
      return code;
    }),
    ANTIGUEDAD_ANOS: wrap('ANTIGUEDAD_ANOS', ([d], used) => {
      const day = asDay(d, 'ANTIGUEDAD_ANOS');
      const cid = contractAt(day, 'ANTIGUEDAD_ANOS', used);
      const start = byContract('CTR.FECHA_INICIO', cid)[0];
      if (!start) throw nv('ANTIGUEDAD_ANOS', 'sin fecha de inicio integrada para el contrato');
      return completedYears(String(start.value), day);
    }),
    ANTIGUEDAD_RELACION_ANOS: wrap('ANTIGUEDAD_RELACION_ANOS', ([d], used) => {
      const day = asDay(d, 'ANTIGUEDAD_RELACION_ANOS');
      const cid = contractAt(day, 'ANTIGUEDAD_RELACION_ANOS', used);
      const rel = byContract('CTR.INICIO_RELACION', cid).find((x) => covers(x, day));
      const start = rel ?? byContract('CTR.FECHA_INICIO', cid)[0];
      if (!start) throw nv('ANTIGUEDAD_RELACION_ANOS', 'sin fecha de inicio integrada para el contrato');
      if (rel) used.push(rel);
      return completedYears(String(start.value), day);
    }),
    CONTINUIDAD_RELACION: wrap('CONTINUIDAD_RELACION', ([d], used) => {
      const day = asDay(d, 'CONTINUIDAD_RELACION');
      const cid = contractAt(day, 'CONTINUIDAD_RELACION', used);
      const r = byContract('CTR.CONTINUIDAD', cid).find((x) => covers(x, day));
      if (r) used.push(r);
      return r ? String(r.value) : 'NO_INTEGRADA';
    }),
    CARGAS_RECONOCIDAS: wrap('CARGAS_RECONOCIDAS', ([d], used) => {
      const day = asDay(d, 'CARGAS_RECONOCIDAS');
      const r = of('AFA.CARGAS').find((x) => covers(x, day));
      if (!r) throw nv('CARGAS_RECONOCIDAS', `sin cargas familiares integradas al ${day}`);
      used.push(r);
      return Number(r.value);
    }),
    HORAS_CAPACITACION: wrap('HORAS_CAPACITACION', ([p], used) => {
      const [from, to] = periodRange(asPeriod(p, 'HORAS_CAPACITACION'));
      const recs = of('CAP.HORAS').filter((r) => overlapDays(r, from, to) > 0);
      if (!recs.length) throw nv('HORAS_CAPACITACION', `sin cursos integrados en el período ${p}`);
      used.push(...recs);
      return recs.reduce((s, r) => s + Number(r.value), 0);
    }),
    CURSO_APROBADO: wrap('CURSO_APROBADO', ([c, p], used) => {
      const [from, to] = periodRange(asPeriod(p, 'CURSO_APROBADO'));
      const r = of('CAP.APROBADO').find((x) => x.instanceKey === String(c) && overlapDays(x, from, to) > 0);
      if (!r) throw nv('CURSO_APROBADO', `sin registro del curso '${c}' en el período ${p}`);
      used.push(r);
      return r.value === true ? 1 : 0;
    }),
    VALOR_DATO: wrap('VALOR_DATO', ([item, d], used) => {
      const day = asDay(d, 'VALOR_DATO');
      const code = String(item);
      const rows = of(code).filter((r) => covers(r, day));
      const r = rows.find((x) => focus.contractId && x.contractId === focus.contractId) ?? rows.find((x) => x.contractId === null) ?? (focus.contractId ? undefined : rows[0]);
      if (!r || r.value === null) throw nv('VALOR_DATO', `sin ${code} vigente al ${day} en Clases de Datos`);
      used.push(r);
      if (typeof r.value === 'boolean') return r.value ? 1 : 0;
      if (typeof r.value === 'number') return r.value;
      return r.value !== '' && Number.isFinite(Number(r.value)) ? Number(r.value) : String(r.value);
    }),
    REDUCCION_RECLAMOS: wrap('REDUCCION_RECLAMOS', ([c, p], used) => {
      const per = asPeriod(p, 'REDUCCION_RECLAMOS');
      const id = ccId(c, 'REDUCCION_RECLAMOS');
      const prev = temporalValues(per).PERIODO_ANTERIOR;
      const pick = (q: Period) => of('IND.RECLAMOS').find((r) => r.instanceKey === id && r.validFrom === `${q}-01`);
      const cur = pick(per), before = pick(prev);
      if (!cur || !before) throw nv('REDUCCION_RECLAMOS', `faltan los reclamos de ${!before ? prev : per} del centro de costo '${c}'`);
      used.push(before, cur);
      const b = Number(before.value), a = Number(cur.value);
      if (b <= 0) throw nv('REDUCCION_RECLAMOS', `reclamos de ${prev} iguales a 0: la variación porcentual no es calculable`);
      return Math.round(((b - a) / b) * 100 * 10000) / 10000;
    }),
  };
}
