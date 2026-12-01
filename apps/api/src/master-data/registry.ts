/**
 * MNT-01 — Registro único de mantenedores de datos maestros y parámetros del sistema.
 *
 * Cada mantenedor apunta a sus recursos y tablas EXISTENTES (no se crean tablas ni servicios paralelos): el alta,
 * la modificación, el cambio de estado y la eliminación siguen usando los endpoints y servicios oficiales de cada
 * módulo; este registro agrega la clasificación funcional, los permisos granulares por categoría, la exportación,
 * la importación masiva y la verificación de dependencias.
 *
 * Clases de datos (no todo selector es un mantenedor):
 * - CATALOGO: lista administrable por el negocio.
 * - LEGAL: tabla legal oficial (valores normados; cambio controlado y sensible).
 * - CONFIGURACION: parámetro de configuración que gobierna el cálculo o la operación (sensible).
 */
export type Category = 'org' | 'positions' | 'people' | 'social' | 'payments' | 'geo' | 'aps' | 'legal';
export type DataClass = 'CATALOGO' | 'LEGAL' | 'CONFIGURACION';
export type Op = 'view' | 'create' | 'update' | 'delete' | 'status' | 'import' | 'export';
export const OPS: Op[] = ['view', 'create', 'update', 'delete', 'status', 'import', 'export'];

export const CATEGORIES: Record<Category, { label: string; order: number; description: string }> = {
  org: { label: 'Estructura organizacional', order: 1, description: 'Cargos, centros de costo, bandas salariales y estructura de la compañía' },
  positions: { label: 'Cargos, posiciones y profesiones', order: 2, description: 'Catálogos que clasifican cargos y posiciones: familias, niveles, competencias, profesiones y establecimientos' },
  people: { label: 'Personas, contratos y movimientos', order: 3, description: 'Tipos y modalidades de contrato, regímenes, estamentos, eventos y motivos de movimientos' },
  social: { label: 'Instituciones previsionales y de salud', order: 4, description: 'AFP, instituciones de salud, mutualidades y cajas de compensación' },
  payments: { label: 'Bancos y medios de pago', order: 5, description: 'Bancos, tipos de cuenta y formas de pago' },
  geo: { label: 'Geografía y nacionalidades', order: 6, description: 'Países, regiones, comunas y nacionalidades' },
  aps: { label: 'Salud primaria (APS) y formación', order: 7, description: 'Catálogos del Estatuto de Atención Primaria y de formación' },
  legal: { label: 'Tablas legales oficiales', order: 8, description: 'Indicadores económicos y tabla del impuesto único: valores normados' },
};

export interface MaintainerDef {
  key: string;
  label: string;
  category: Category;
  dataClass: DataClass;
  /** Recurso HTTP oficial, sin barra inicial (p. ej. 'contract-types' o 'position-catalogs/GRADE'). */
  resource: string;
  /** Tabla de la base (Prisma usa el nombre del modelo). */
  table: string;
  /** Filtro fijo de la tabla (catálogos tipados que comparten tabla). */
  fixed?: Record<string, string>;
  /** Parámetro sensible: por la vía granular exige además masterdata.sensitive para escribir. */
  sensitive?: boolean;
  /**
   * Eliminación: 'endpoint' = DELETE oficial elimina; 'generic' = el DELETE oficial solo desactiva, la eliminación
   * definitiva la hace este módulo tras verificar dependencias; 'org' = análisis de impacto de la estructura (ORG-DEL).
   */
  deleteMode: 'endpoint' | 'generic' | 'org';
  /** El DELETE oficial equivale a desactivar (se clasifica como cambio de estado). */
  deleteDeactivates?: boolean;
  /** Importación masiva habilitada (catálogos donde tiene sentido funcional). */
  importable?: boolean;
  /** Columnas excluidas de la plantilla de importación (técnicas o administradas por el sistema). */
  importExclude?: string[];
  /** Resolución por código de las llaves foráneas que apuntan a tablas compartidas (catálogo tipado). */
  refFilters?: Record<string, Record<string, string>>;
  /** Asociaciones múltiples importables/exportables como códigos separados por «;» (p. ej. competencias del cargo). */
  links?: Record<string, { label: string; linkTable: string; ownerCol: string; itemCol: string; where: Record<string, string>; refTable: string; refFilter: Record<string, string> }>;
  /** AUT-01: columnas obligatorias por regla de negocio aunque la base las admita vacías (p. ej. la profesión de una especialidad). */
  requiredCols?: string[];
  /** AUT-01: denominación de una columna propia de este mantenedor en la plantilla (p. ej. parentId → «Profesión»). */
  colLabels?: Record<string, string>;
  /** Listas de referencias del cuerpo (campo → tabla), para el control de alcance (p. ej. competencyIds del cargo). */
  arrayRefs?: Record<string, string>;
  /** Clave del mantenedor en la interfaz cuando tiene pantalla propia fuera del concentrador. */
  route?: string;
}

const POS_TYPES: Array<[string, string, Partial<MaintainerDef>?]> = [
  ['OCCUPATIONAL_FAMILY', 'Familias ocupacionales'], ['CARGO_CLASSIFICATION', 'Clasificaciones de cargo'], ['RESPONSIBILITY_LEVEL', 'Niveles de responsabilidad'],
  ['PROFESSIONAL_CATEGORY', 'Categorías profesionales'], ['COMPETENCY_PROFILE', 'Perfiles de competencias'], ['COMPETENCY', 'Competencias'],
  ['EDUCATION_REQUIREMENT', 'Requisitos de formación'], ['POSITION_TYPE', 'Tipos de posición'], ['HIERARCHY_LEVEL', 'Niveles jerárquicos'],
  ['GRADE', 'Grados o clasificaciones'], ['WORKDAY_MODALITY', 'Modalidades de jornada'], ['ADMIN_STATUS', 'Estados administrativos'], ['BUDGET_STATUS', 'Estados presupuestarios'],
  ['PROFESSION', 'Profesiones', { route: '/professions' }], ['PROFESSIONAL_SPECIALTY', 'Especialidades profesionales', { route: '/professions', refFilters: { parentId: { catalogType: 'PROFESSION' } }, requiredCols: ['parentId'], colLabels: { parentId: 'Profesión' } }],
  ['PROFESSIONAL_REQUIREMENT', 'Requisitos y habilitaciones profesionales', { route: '/professions' }],
  ['WORKPLACE', 'Establecimientos y lugares de trabajo', { deleteMode: 'org' }],
];
const posCatalog = (type: string, label: string, extra: Partial<MaintainerDef> = {}): MaintainerDef => ({
  key: `pos.${type}`, label, category: 'positions', dataClass: 'CATALOGO', resource: `position-catalogs/${type}`, table: 'PositionCatalogItem',
  fixed: { catalogType: type }, deleteMode: 'generic', deleteDeactivates: true, importable: true, importExclude: ['catalogType', 'attributes', 'sortOrder'], ...extra,
});
const POS_REF = (type: string) => ({ catalogType: type });

const simple = (key: string, label: string, category: Category, table: string, extra: Partial<MaintainerDef> = {}): MaintainerDef =>
  ({ key, label, category, dataClass: 'CATALOGO', resource: key, table, deleteMode: 'endpoint', importable: true, ...extra });

export const MAINTAINERS: MaintainerDef[] = [
  // Estructura organizacional (los mantenedores existentes conservan su ubicación en Gestión de Personas).
  { key: 'cargos', label: 'Cargos', category: 'org', dataClass: 'CATALOGO', resource: 'cargos', table: 'Cargo', deleteMode: 'org', importable: true, route: '/cargos',
    arrayRefs: { competencyIds: 'PositionCatalogItem', educationRequirementIds: 'PositionCatalogItem' },
    links: {
      competencyIds: { label: 'Competencias (códigos)', linkTable: 'CargoCatalogItem', ownerCol: 'cargoId', itemCol: 'catalogItemId', where: { kind: 'COMPETENCY' }, refTable: 'PositionCatalogItem', refFilter: { catalogType: 'COMPETENCY' } },
      educationRequirementIds: { label: 'Requisitos de formación (códigos)', linkTable: 'CargoCatalogItem', ownerCol: 'cargoId', itemCol: 'catalogItemId', where: { kind: 'EDUCATION_REQUIREMENT' }, refTable: 'PositionCatalogItem', refFilter: { catalogType: 'EDUCATION_REQUIREMENT' } },
    },
    refFilters: { occupationalFamilyId: POS_REF('OCCUPATIONAL_FAMILY'), classificationId: POS_REF('CARGO_CLASSIFICATION'), responsibilityLevelId: POS_REF('RESPONSIBILITY_LEVEL'), professionalCategoryId: POS_REF('PROFESSIONAL_CATEGORY'), competencyProfileId: POS_REF('COMPETENCY_PROFILE') } },
  // AUT-01: el responsable (colaborador) se asigna en el formulario: la plantilla no expone identificadores internos ni datos personales.
  { key: 'cost-centers', label: 'Centros de costo', category: 'org', dataClass: 'CATALOGO', resource: 'cost-centers', table: 'CostCenter', deleteMode: 'org', importable: true, route: '/cost-centers', importExclude: ['managerEmployeeId'] },
  { key: 'salary-bands', label: 'Bandas salariales', category: 'org', dataClass: 'CATALOGO', resource: 'salary-bands', table: 'SalaryBand', deleteMode: 'generic', deleteDeactivates: true, importable: true, route: '/salary-bands',
    refFilters: { occupationalFamilyId: POS_REF('OCCUPATIONAL_FAMILY'), gradeId: POS_REF('GRADE') } },
  simple('business-units', 'Unidades de negocio', 'org', 'BusinessUnit', { route: '/business-units' }),
  simple('divisions', 'Divisiones', 'org', 'Division', { route: '/divisions' }),
  simple('legal-entities', 'Entidades legales (empresas)', 'org', 'LegalEntity', { sensitive: true, importable: false, route: '/legal-entities' }),
  // Cargos, posiciones y profesiones (catálogos tipados de PositionCatalogItem).
  ...POS_TYPES.map(([t, l, x]) => posCatalog(t, l, x)),
  // Personas, contratos y movimientos.
  simple('labor-regimes', 'Regímenes jurídicos', 'people', 'LaborRegime', { dataClass: 'CONFIGURACION', sensitive: true, importable: false }),
  simple('contract-types', 'Tipos y modalidades de contrato', 'people', 'ContractType'),
  simple('staff-categories', 'Estamentos (clasificación por régimen)', 'people', 'StaffCategory'),
  simple('event-types', 'Tipos de evento (movimientos de personal)', 'people', 'EventType', { dataClass: 'CONFIGURACION' }),
  simple('event-reasons', 'Motivos de movimientos de personal', 'people', 'EventReason'),
  simple('contract-annex-types', 'Tipos de anexo de contrato', 'people', 'ContractAnnexType'),
  simple('address-types', 'Tipos de domicilio', 'people', 'AddressType'),
  simple('phone-types', 'Tipos de teléfono', 'people', 'PhoneType'),
  // Instituciones previsionales y de salud (tasas y códigos oficiales: sensibles).
  simple('afp-entities', 'AFP', 'social', 'AfpEntity', { sensitive: true, dataClass: 'LEGAL', importable: false }),
  simple('health-institutions', 'Instituciones de salud', 'social', 'HealthInstitution', { sensitive: true, importable: false }),
  simple('mutualities', 'Mutualidades', 'social', 'Mutuality', { sensitive: true, importable: false }),
  simple('ccafs', 'Cajas de compensación', 'social', 'Ccaf', { sensitive: true, importable: false }),
  // Bancos y medios de pago.
  simple('banks', 'Bancos', 'payments', 'Bank'),
  simple('bank-account-types', 'Tipos de cuenta bancaria', 'payments', 'BankAccountType'),
  simple('payment-methods', 'Formas de pago', 'payments', 'PaymentMethod'),
  // Geografía.
  simple('countries', 'Países', 'geo', 'Country'),
  simple('regions', 'Regiones', 'geo', 'Region'),
  simple('communes', 'Comunas', 'geo', 'Commune'),
  simple('nationalities', 'Nacionalidades', 'geo', 'Nationality'),
  // Salud primaria (APS) y formación.
  simple('aps-employee-categories', 'Categorías funcionarias APS', 'aps', 'ApsEmployeeCategory', { dataClass: 'CONFIGURACION', sensitive: true, importable: false }),
  simple('aps-facility-types', 'Tipos de establecimiento APS', 'aps', 'ApsFacilityType'),
  simple('aps-health-facilities', 'Establecimientos de salud APS', 'aps', 'ApsHealthFacility'),
  simple('aps-health-services', 'Servicios de salud', 'aps', 'ApsHealthService'),
  simple('aps-labor-institutions', 'Instituciones laborales APS', 'aps', 'ApsLaborInstitution'),
  simple('aps-professions', 'Profesiones APS', 'aps', 'ApsProfession'),
  simple('aps-training-types', 'Tipos de capacitación', 'aps', 'ApsTrainingType'),
  simple('aps-training-technical-levels', 'Niveles técnicos de capacitación', 'aps', 'ApsTrainingTechnicalLevel'),
  simple('aps-training-evaluation-levels', 'Niveles de evaluación de capacitación', 'aps', 'ApsTrainingEvaluationLevel'),
  simple('aps-training-duration-rules', 'Reglas de duración de capacitación', 'aps', 'ApsTrainingDurationRule', { dataClass: 'CONFIGURACION', sensitive: true, importable: false }),
  simple('education-types', 'Tipos de educación', 'aps', 'EducationType'),
  simple('education-institution-types', 'Tipos de institución educacional', 'aps', 'EducationInstitutionType'),
  simple('education-institutions', 'Instituciones educacionales', 'aps', 'EducationInstitution'),
  // Tablas legales oficiales (se mantienen, no se importan masivamente).
  simple('economic-indicators', 'Indicadores económicos (UF, UTM, ingreso mínimo, topes)', 'legal', 'EconomicIndicator', { dataClass: 'LEGAL', sensitive: true, importable: false }),
  simple('tax-brackets', 'Tabla del impuesto único', 'legal', 'TaxBracket', { dataClass: 'LEGAL', sensitive: true, importable: false }),
];

export const BY_KEY = new Map(MAINTAINERS.map((m) => [m.key, m]));
export const perm = (category: Category, op: Op) => `masterdata.${category}.${op}`;
export const SENSITIVE_PERMISSION = 'masterdata.sensitive';

/** Mantenedor al que pertenece una ruta (sin el prefijo /api): el recurso más largo que la contiene. */
export function resolveMaintainer(path: string): { def: MaintainerDef; rest: string[] } | null {
  const segs = path.split('?')[0].split('/').filter(Boolean);
  let best: { def: MaintainerDef; rest: string[] } | null = null;
  for (const def of MAINTAINERS) {
    const r = def.resource.split('/');
    if (r.length > segs.length || !r.every((s, i) => s === segs[i])) continue;
    if (!best || r.length > best.def.resource.split('/').length) best = { def, rest: segs.slice(r.length) };
  }
  return best;
}

const STATUS_KEYS = new Set(['status', 'isActive', 'effectiveTo']);
/** Operación funcional de una solicitud HTTP sobre un mantenedor (null = no es una operación de mantenedor). */
export function opOf(def: MaintainerDef, method: string, rest: string[], body: unknown): Op | null {
  const m = method.toUpperCase();
  if (m === 'GET') return 'view';
  if (m === 'POST' && rest.length === 0) return 'create';
  if (m === 'POST' && rest.length === 2 && ['deactivate', 'reactivate'].includes(rest[1])) return 'status';
  if ((m === 'PATCH' || m === 'PUT') && rest.length === 1) {
    const keys = body && typeof body === 'object' ? Object.keys(body as Record<string, unknown>).filter((k) => (body as Record<string, unknown>)[k] !== undefined) : [];
    return keys.length && keys.every((k) => STATUS_KEYS.has(k)) && keys.some((k) => k !== 'effectiveTo') ? 'status' : 'update';
  }
  if (m === 'DELETE' && rest.length === 1) return def.deleteDeactivates ? 'status' : 'delete';
  return null;
}

interface Holder { permissions?: string[] | null }
/** Concesión por la vía granular (permiso explícito; nunca implícito por rol legado). */
export function granularAllows(user: Holder | null | undefined, def: MaintainerDef, op: Op): boolean {
  const p = user?.permissions ?? [];
  if (!p.includes(perm(def.category, op))) return false;
  if (def.sensitive && op !== 'view' && op !== 'export' && !p.includes(SENSITIVE_PERMISSION)) return false;
  return true;
}

/** Usada por los guards: ¿la ruta es una operación de mantenedor concedida por permiso granular explícito? */
export function granularRouteGrant(user: Holder | null | undefined, method: string, url: string, body: unknown): boolean {
  if (!user?.permissions?.some((p) => p.startsWith('masterdata.'))) return false;
  const path = url.split('?')[0].replace(/^\/?api\//, '');
  // ORG-DEL: eliminar o desactivar cargos, centros de costo y establecimientos usa el análisis de impacto común.
  const org = /^org-objects\/(cargo|costCenter|workplace)\/[^/]+\/(impact|execute)$/.exec(path);
  if (org) {
    const def = BY_KEY.get({ cargo: 'cargos', costCenter: 'cost-centers', workplace: 'pos.WORKPLACE' }[org[1]]!)!;
    const mode = (body as { mode?: string } | null)?.mode;
    const op: Op = org[2] === 'impact' ? 'view' : mode === 'DEACTIVATE' ? 'status' : 'delete';
    return granularAllows(user, def, op);
  }
  // PROF-ESP-01: las asociaciones profesión ↔ especialidad forman parte del mantenedor de Especialidades profesionales
  // (consultar = ver; asociar o modificar = modificar; desactivar = cambio de estado).
  const ps = /^profession-specialties(?:\/([^/]+))?$/.exec(path);
  if (ps) {
    const m = method.toUpperCase(), def = BY_KEY.get('pos.PROFESSIONAL_SPECIALTY')!;
    const op: Op | null = m === 'GET' ? 'view' : (m === 'POST' && !ps[1]) || (m === 'PATCH' && ps[1]) ? 'update' : m === 'DELETE' && ps[1] ? 'status' : null;
    return !!op && granularAllows(user, def, op);
  }
  // Historiales de los mantenedores (bitácora común y bitácora de catálogos): con el permiso de consulta del mantenedor.
  const hist = /^master-data-history\/([^/]+)\/[^/]+$/.exec(path);
  if (hist && method.toUpperCase() === 'GET' && hist[1] === 'ProfessionSpecialty') return granularAllows(user, BY_KEY.get('pos.PROFESSIONAL_SPECIALTY')!, 'view');
  if (hist && method.toUpperCase() === 'GET') return MAINTAINERS.some((m) => m.table === hist[1] && granularAllows(user, m, 'view'));
  if (path === 'maintainer-audit/resources' && method.toUpperCase() === 'GET') return MAINTAINERS.some((m) => granularAllows(user, m, 'view'));
  const aud = /^maintainer-audit\/([^/]+)\/[^/]+$/.exec(path);
  if (aud && method.toUpperCase() === 'GET') return MAINTAINERS.some((m) => m.resource === aud[1] && granularAllows(user, m, 'view'));
  const hit = resolveMaintainer(path);
  if (!hit) return false;
  const op = opOf(hit.def, method, hit.rest, body);
  return !!op && granularAllows(user, hit.def, op);
}
