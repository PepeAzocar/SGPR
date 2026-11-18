/**
 * FICHA-ACC: reglas puras de los accesos rápidos de la Ficha del Colaborador (sin React, testeables).
 * El contexto de la persona viaja SIEMPRE por su ID interno y se valida contra su RUN en el backend.
 */

export interface AccessUser { role?: string | null; permissions?: string[] | null }

/** Permisos de consulta del módulo Honorarios (mismo criterio que la API: cualquiera de ellos). */
export const HON_VIEW_PERMISSIONS = ['honorarios.view', 'honorarios.contract.manage', 'honorarios.contract.activate', 'honorarios.document.register', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.config'];

export type AccessGroup = 'personal' | 'laboral' | 'remuneraciones' | 'servicios';
export const GROUP_LABELS: Record<AccessGroup, string> = {
  personal: 'Información personal y familiar',
  laboral: 'Relaciones laborales y desarrollo',
  remuneraciones: 'Remuneraciones y situaciones especiales',
  servicios: 'Prestación de servicios',
};
export const GROUP_ORDER: AccessGroup[] = ['personal', 'laboral', 'remuneraciones', 'servicios'];

export interface AccessRule {
  key: string;
  label: string;
  group: AccessGroup;
  /** Cualquiera de estos permisos habilita el acceso (vacío = basta con poder ver la ficha). */
  anyPermission?: string[];
  /** Además del rol ADMIN, el rol legado RRHH lo habilita (mismo criterio que el backend de esa ruta). */
  legacyRrhh?: boolean;
}

/**
 * Orden y agrupación de los diez accesos. El permiso de cada uno replica el de su módulo de destino:
 * ocultar un acceso no reemplaza el control del backend, solo evita ofrecer lo que la API rechazará.
 */
export const ACCESS_RULES: AccessRule[] = [
  { key: 'addresses', label: 'Domicilios', group: 'personal' },
  { key: 'phones', label: 'Teléfonos', group: 'personal' },
  // Datos de terceros (Ley 21.719): el backend exige people.family.view, sin el atajo del rol RRHH.
  { key: 'familyGroup', label: 'Grupo Familiar', group: 'personal', anyPermission: ['people.family.view', 'people.family.manage'] },
  // MOV-01: historial integral de movimientos, situación a fecha y conciliación con Nómina (solo consulta).
  { key: 'laborHistory', label: 'Historial Laboral', group: 'laboral', anyPermission: ['people.view', 'people.manage'], legacyRrhh: true },
  { key: 'contracts', label: 'Contratos', group: 'laboral', anyPermission: ['people.view', 'people.manage'], legacyRrhh: true },
  { key: 'training', label: 'Capacitación', group: 'laboral', anyPermission: ['people.view', 'people.manage'], legacyRrhh: true },
  { key: 'separation', label: 'Desvinculación', group: 'laboral', anyPermission: ['finiquito.view'] },
  // CIERRE: igual que la API (dato sensible, sin el atajo del rol RRHH): people.bank.view o people.bank.manage.
  { key: 'bankAccounts', label: 'Registro Bancario', group: 'remuneraciones', anyPermission: ['people.bank.view', 'people.bank.manage'] },
  { key: 'judicialRetentions', label: 'Retenciones Judiciales', group: 'remuneraciones', anyPermission: ['judicial.view'] },
  { key: 'medicalLeaves', label: 'Licencias Médicas', group: 'remuneraciones', anyPermission: ['medical_leaves.view'] },
  { key: 'honorarios', label: 'Honorarios', group: 'servicios', anyPermission: HON_VIEW_PERMISSIONS },
];

export function accessAllowed(rule: Pick<AccessRule, 'anyPermission' | 'legacyRrhh'>, user: AccessUser | null | undefined): boolean {
  if (!user) return false;
  if (!rule.anyPermission?.length) return true;
  if (user.role === 'ADMIN') return true;
  if (rule.legacyRrhh && user.role === 'RRHH') return true;
  const perms = user.permissions ?? [];
  return rule.anyPermission.some((p) => perms.includes(p));
}

export function groupAccesses<T extends { group: AccessGroup }>(items: T[]): Array<{ group: AccessGroup; label: string; items: T[] }> {
  return GROUP_ORDER.map((g) => ({ group: g, label: GROUP_LABELS[g], items: items.filter((i) => i.group === g) })).filter((g) => g.items.length > 0);
}

// ── Contexto de navegación ───────────────────────────────────────────────────────────────
/** Estado que acompaña la navegación desde un acceso rápido hacia la pantalla completa del módulo. */
export interface FichaReturn { employeeId: string; personLabel: string; rut: string | null; access: string }
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function returnState(ctx: FichaReturn) {
  return { fichaReturn: ctx };
}

/** Lee el estado de retorno; descarta valores manipulados o de forma incorrecta. */
export function readReturn(state: unknown): FichaReturn | null {
  const r = (state as { fichaReturn?: Partial<FichaReturn> } | null)?.fichaReturn;
  if (!r || typeof r.employeeId !== 'string' || !ID.test(r.employeeId)) return null;
  if (typeof r.access !== 'string' || !ACCESS_RULES.some((a) => a.key === r.access)) return null;
  return { employeeId: r.employeeId, personLabel: typeof r.personLabel === 'string' ? r.personLabel.slice(0, 200) : '', rut: typeof r.rut === 'string' ? r.rut.slice(0, 20) : null, access: r.access };
}

/** Ruta de regreso: la ficha de la misma persona con el acceso reabierto. */
export function returnPath(r: FichaReturn): string {
  return `/employees/${encodeURIComponent(r.employeeId)}?acceso=${encodeURIComponent(r.access)}`;
}

/** Acceso solicitado por la URL de la ficha (?acceso=...), solo si existe. */
export function requestedAccess(search: string): string | null {
  const v = new URLSearchParams(search).get('acceso');
  return v && ACCESS_RULES.some((a) => a.key === v) ? v : null;
}

// ── Contratos laborales ─────────────────────────────────────────────────────────────────
export interface ContractLike { id: string; startDate: string; endDate?: string | null; isActive?: boolean; validity?: string }
/** Mismo criterio y orden que contractValidity del backend (apps/api/src/contracts/agreement-validity.ts). */
export type ContractState = 'VIGENTE' | 'FUTURO' | 'FINALIZADO' | 'NO_VIGENTE';
const d10 = (s: string | null | undefined) => (s ? s.slice(0, 10) : null);

export function contractState(c: ContractLike, today: string): ContractState {
  if (c.validity && ['VIGENTE', 'FUTURO', 'FINALIZADO', 'NO_VIGENTE'].includes(c.validity)) return c.validity as ContractState;
  if (d10(c.startDate)! > today) return 'FUTURO';
  const to = d10(c.endDate);
  if (to && to < today) return 'FINALIZADO';
  if (c.isActive === false) return 'NO_VIGENTE';
  return 'VIGENTE';
}

/** IDs de contratos laborales vigentes que coexisten con otro vigente (contratos simultáneos). */
export function simultaneous(contracts: ContractLike[], today: string): Set<string> {
  const active = contracts.filter((c) => contractState(c, today) === 'VIGENTE');
  return new Set(active.length > 1 ? active.map((c) => c.id) : []);
}

/** Verifica que todos los registros devueltos pertenezcan a la persona del contexto (defensa adicional). */
export function onlyOwn<T extends { employeeId?: string | null }>(rows: T[], employeeId: string): { rows: T[]; foreign: number } {
  const own = rows.filter((r) => r.employeeId === employeeId);
  return { rows: own, foreign: rows.length - own.length };
}

// ── Contexto devuelto por GET /employees/:id/context ──────────────────────────────────────
export type RelationType = 'LABORAL' | 'HONORARIOS' | 'LABORAL_Y_HONORARIOS' | 'SIN_RELACION';
export interface PersonContextData {
  person: { id: string; kind: 'PERSONA_NATURAL'; name: string; rut: string | null; rutDisplay: string | null; rutValid: boolean | null; documentType: string; documentNumber: string; status: string };
  relationType: RelationType;
  relationLabel: string;
  labor: { total: number; active: number };
  /** null: el usuario no tiene permisos de Honorarios (no se revela si existen prestaciones). */
  honorarios: { total: number; active: number } | null;
  employers: Array<{ legalEntityId: string; name: string; rut: string | null; relations: Array<'LABORAL' | 'HONORARIOS'> }>;
  scopeRestricted: boolean;
}

/** El contexto recibido debe ser el de la persona abierta (evita mostrar datos de una ficha anterior). */
export function contextMatches(ctx: PersonContextData | null, employeeId: string | null | undefined): ctx is PersonContextData {
  return !!ctx && !!employeeId && ctx.person.id === employeeId;
}

/** Texto de los empleadores para la cabecera: «Empresa (laboral, honorarios)». */
export function employersLabel(ctx: PersonContextData): string {
  if (!ctx.employers.length) return 'Sin empleador vinculado';
  const kind = { LABORAL: 'laboral', HONORARIOS: 'honorarios' } as const;
  return ctx.employers.map((e) => `${e.name} (${e.relations.map((r) => kind[r]).join(' y ')})`).join(' · ');
}
