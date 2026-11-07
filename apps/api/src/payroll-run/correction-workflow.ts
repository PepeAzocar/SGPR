import { hasEffectivePermission } from '../common/security/approval-permissions.js';
/**
 * Asistente de nóminas de corrección (COR-01). Reglas puras: etapas del asistente,
 * circuito de aprobación con segregación de funciones y agrupación de diferencias por
 * rubro. No calcula remuneraciones: el cálculo lo hace el motor existente (B7).
 */
import { Dec, type Decimal } from './calculation-types.js';

export const MIN_REASON = 10;
export const MIN_LEVELS = 2;
/** REV-01: permisos admitidos para los niveles del circuito (las rutas de decisión exigen uno de ellos). */
export const CIRCUIT_PERMISSIONS = ['payroll.correction.review', 'payroll.correction.approve', 'payroll.correction.close'] as const;

export type StepKey = 'create' | 'employees' | 'calculate' | 'review';
export type StepStatus = 'done' | 'current' | 'pending';
export const STEP_LABELS: Record<StepKey, string> = {
  create: '1. Crear corrección',
  employees: '2. Seleccionar colaboradores',
  calculate: '3. Calcular corrección',
  review: '4. Revisar y cerrar',
};

export interface WizardFacts {
  status: string;
  reason: string | null;
  selectedCount: number;
  /** Última ejecución de cálculo terminada (no en curso). */
  lastRun: { status: string; createdAt: Date } | null;
  /** Último cambio de la selección o del motivo (un cambio posterior al cálculo exige recalcular). */
  selectionChangedAt: Date | null;
}

export const reasonValid = (r: string | null | undefined) => (r ?? '').trim().length >= MIN_REASON;

/** El cálculo vigente ya no refleja la selección (se agregó o retiró alguien después). */
export function calculationStale(f: WizardFacts): boolean {
  if (!f.lastRun) return true;
  if (f.lastRun.status === 'FAILED') return true;
  return !!f.selectionChangedAt && f.selectionChangedAt.getTime() > f.lastRun.createdAt.getTime();
}

export function wizardSteps(f: WizardFacts): { steps: Array<{ key: StepKey; label: string; status: StepStatus }>; current: StepKey | null } {
  const closed = f.status === 'CLOSED';
  const done: Record<StepKey, boolean> = {
    create: closed || reasonValid(f.reason),
    employees: closed || f.selectedCount > 0,
    calculate: closed || f.status === 'APPROVED' || (f.status === 'CALCULATED' && !calculationStale(f)),
    review: closed,
  };
  const order: StepKey[] = ['create', 'employees', 'calculate', 'review'];
  const current = f.status === 'CANCELLED' ? null : order.find((k) => !done[k]) ?? null;
  return { steps: order.map((key) => ({ key, label: STEP_LABELS[key], status: done[key] ? 'done' : key === current ? 'current' : 'pending' })), current };
}

export interface CircuitLevel { level: number; label: string; permissionCode: string }
export interface Decision { level: number; decision: 'APROBADA' | 'RECHAZADA'; userId: string; userEmail: string }
export interface Actor { userId: string; email: string; role: string; permissions: string[] }

export function circuitErrors(levels: CircuitLevel[]): string[] {
  const errors: string[] = [];
  if (levels.length < MIN_LEVELS) errors.push(`El circuito requiere al menos ${MIN_LEVELS} niveles de aprobación`);
  const nums = levels.map((l) => l.level).sort((a, b) => a - b);
  if (nums.some((n, i) => n !== i + 1)) errors.push('Los niveles deben numerarse correlativamente desde 1');
  if (levels.some((l) => !l.label.trim() || !l.permissionCode.trim())) errors.push('Cada nivel requiere nombre y permiso');
  if (levels.some((l) => !(CIRCUIT_PERMISSIONS as readonly string[]).includes(l.permissionCode))) errors.push(`Los niveles solo admiten los permisos de corrección: ${CIRCUIT_PERMISSIONS.join(', ')}`);
  return errors;
}

/** SEG-CIERRE: los permisos del circuito son de aprobación: el ADMIN legado no los tiene implícitamente. */
export const hasPermission = (a: Actor, code: string) => hasEffectivePermission(a, code);

/**
 * Siguiente decisión pendiente del circuito y si el usuario puede tomarla. Reglas:
 * niveles en orden; un rechazo detiene el circuito hasta recalcular; quien solicitó o
 * calculó no aprueba; una persona decide a lo más un nivel de la misma ejecución.
 */
export function nextApproval(levels: CircuitLevel[], decisions: Decision[], actor: Actor, requesters: string[]) {
  const sorted = [...levels].sort((a, b) => a.level - b.level);
  const rejected = decisions.find((d) => d.decision === 'RECHAZADA') ?? null;
  const approvedLevels = new Set(decisions.filter((d) => d.decision === 'APROBADA').map((d) => d.level));
  const next = rejected ? null : sorted.find((l) => !approvedLevels.has(l.level)) ?? null;
  const reasons: string[] = [];
  if (rejected) reasons.push(`El nivel ${rejected.level} rechazó el cálculo: corrija y vuelva a calcular`);
  if (next) {
    const me = actor.email.toLowerCase();
    if (requesters.map((r) => r.toLowerCase()).includes(me)) reasons.push('Usted solicitó o calculó esta corrección: debe aprobarla otra persona');
    if (decisions.some((d) => d.userId === actor.userId)) reasons.push('Usted ya decidió otro nivel de este cálculo: el siguiente nivel corresponde a otra persona');
    if (!hasPermission(actor, next.permissionCode)) reasons.push(`Requiere el permiso ${next.permissionCode} (${next.label})`);
  }
  return { next, rejected, complete: !rejected && !next && sorted.length >= MIN_LEVELS, canDecide: !!next && reasons.length === 0, reasons };
}

/** Rubros de la comparación: haberes, descuentos (imposiciones, impuestos, otros), aportes del empleador. */
export type Bucket = 'HABER' | 'IMPOSICION' | 'IMPUESTO' | 'OTRO_DESCUENTO' | 'APORTE_EMPLEADOR' | 'INFORMATIVO';
const IMPOSICIONES = new Set(['AFP', 'AFP_COMISION', 'SALUD', 'SALUD_ADICIONAL', 'AFC']);
const IMPUESTOS = new Set(['IMPUESTO_UNICO']);

export function bucketOf(l: { conceptCode: string; conceptType: 'EARNING' | 'DEDUCTION'; employerCost?: boolean; informative?: boolean }): Bucket {
  if (l.informative) return 'INFORMATIVO';
  if (l.employerCost) return 'APORTE_EMPLEADOR';
  if (l.conceptType === 'EARNING') return 'HABER';
  if (IMPOSICIONES.has(l.conceptCode)) return 'IMPOSICION';
  if (IMPUESTOS.has(l.conceptCode)) return 'IMPUESTO';
  return 'OTRO_DESCUENTO';
}

export interface CompareLine { conceptCode: string; conceptName: string; conceptType: 'EARNING' | 'DEDUCTION'; employerCost?: boolean; informative?: boolean; amount: Decimal | string | number }

/** Original (ya liquidado) vs. recalculado (= original + diferencia) por concepto. */
export function compareConcepts(original: CompareLine[], difference: CompareLine[]) {
  const acc = new Map<string, { conceptCode: string; conceptName: string; bucket: Bucket; original: Decimal; difference: Decimal }>();
  const put = (l: CompareLine, field: 'original' | 'difference') => {
    const cur = acc.get(l.conceptCode) ?? { conceptCode: l.conceptCode, conceptName: l.conceptName, bucket: bucketOf(l), original: new Dec(0), difference: new Dec(0) };
    cur[field] = cur[field].plus(new Dec(l.amount.toString()));
    acc.set(l.conceptCode, cur);
  };
  original.forEach((l) => put(l, 'original'));
  difference.forEach((l) => put(l, 'difference'));
  const order: Bucket[] = ['HABER', 'IMPOSICION', 'IMPUESTO', 'OTRO_DESCUENTO', 'APORTE_EMPLEADOR', 'INFORMATIVO'];
  const lines = [...acc.values()]
    .sort((a, b) => order.indexOf(a.bucket) - order.indexOf(b.bucket) || a.conceptCode.localeCompare(b.conceptCode))
    .map((x) => ({ ...x, recalculated: x.original.plus(x.difference) }));
  const sum = (b: Bucket[], f: 'original' | 'difference' | 'recalculated') => lines.filter((l) => b.includes(l.bucket)).reduce((s, l) => s.plus(l[f]), new Dec(0));
  const totals = (f: 'original' | 'difference' | 'recalculated') => {
    const haberes = sum(['HABER'], f);
    const descuentos = sum(['IMPOSICION', 'IMPUESTO', 'OTRO_DESCUENTO'], f);
    return { haberes, descuentos, imposiciones: sum(['IMPOSICION'], f), impuestos: sum(['IMPUESTO'], f), otrosDescuentos: sum(['OTRO_DESCUENTO'], f), aportesEmpleador: sum(['APORTE_EMPLEADOR'], f), liquido: haberes.minus(descuentos) };
  };
  return { lines, totals: { original: totals('original'), recalculated: totals('recalculated'), difference: totals('difference') } };
}
