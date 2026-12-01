import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { Modal } from './Modal';
import { blankForm, buildPayload, HistoryTable, MaintainerFields, STATUS_OPTIONS, useFieldOptions, type ColumnConfig, type FieldConfig } from './OrgMaintainer';
import { SPECIALTY_SCOPES, specialtyScope, WORKPLACE_KINDS } from '../lib/positionRules';

/**
 * POS-01 — Definición única de los mantenedores maestros (cargos, centros de costo, bandas salariales,
 * profesiones, especialidades y requisitos/habilitaciones): la usan sus mantenedores y la creación
 * rápida desde Posiciones, con los mismos campos, validaciones y servicios.
 */
export type MasterKind = 'cargo' | 'costCenter' | 'band' | 'profession' | 'specialty' | 'requirement'
  // POS-04: catálogos auxiliares de Posiciones y Cargos (mismo mantenedor «Catálogos de posiciones»).
  | 'positionType' | 'family' | 'responsibility' | 'grade' | 'workplace' | 'workdayModality' | 'classification' | 'profCategory' | 'competencyProfile';
type Row = Record<string, any>;
export interface MasterDef {
  label: string; resource: string; historyEntity: string; fields: FieldConfig[]; columns: ColumnConfig[];
  /** Tipo de catálogo de posiciones (PositionCatalogItem.catalogType). */
  catalogType?: string;
  /** Catálogo técnico protegido: se consulta («Ver») pero no se crea desde los accesos rápidos. */
  protected?: boolean;
  /** Campos guardados dentro de `attributes` (ida y vuelta entre el registro y el formulario). */
  toForm?: (row: Row) => Record<string, string>;
  toPayload?: (payload: Record<string, unknown>, form: Record<string, string>, row: Row | null, options: Record<string, any[]>) => Record<string, unknown>;
}

const day = (v: unknown) => (v ? `${String(v).slice(8, 10)}-${String(v).slice(5, 7)}-${String(v).slice(0, 4)}` : '—');
export const statusBadge = (row: { status?: string }) => <span className={`badge ${row.status === 'ACTIVE' ? 'active' : 'terminated'}`}>{row.status === 'ACTIVE' ? 'Activo' : 'Inactivo'}</span>;
const VALIDITY: FieldConfig[] = [
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true }, { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' },
  { key: 'status', label: 'Estado', type: 'select', staticOptions: STATUS_OPTIONS },
];
const BASE_FIELDS = (codeMax = 50): FieldConfig[] => [
  { key: 'code', label: 'Código', type: 'text', required: true, maxLength: codeMax }, { key: 'name', label: 'Denominación', type: 'text', required: true, maxLength: 150 },
  { key: 'description', label: 'Descripción', type: 'textarea', maxLength: 500 },
];
const BASE_COLUMNS: ColumnConfig[] = [
  { key: 'code', label: 'Código' }, { key: 'name', label: 'Denominación' }, { key: 'description', label: 'Descripción' },
  { key: 'effectiveFrom', label: 'Desde', format: day }, { key: 'effectiveTo', label: 'Hasta', format: day }, { key: 'status', label: 'Estado', render: statusBadge },
];
const cat = (type: string) => ({ resource: `/position-catalogs/${type}?status=ACTIVE`, labelKey: 'name' });
const codes = (v: unknown) => (Array.isArray(v) && v.length ? v.map((x: { code?: string; codigo?: string }) => x.code ?? x.codigo).join(', ') : '—');
const ENTITY_FIELD: FieldConfig = { key: 'legalEntityId', label: 'Empresa (vacío = todas)', type: 'select', options: { resource: '/legal-entities' } };
/** Catálogo genérico de posiciones (código, denominación, descripción, empresa, vigencia y estado). */
const catDef = (type: string, label: string, extra: Partial<MasterDef> = {}): MasterDef => ({
  label, resource: `/position-catalogs/${type}`, historyEntity: 'PositionCatalogItem', catalogType: type,
  fields: [...BASE_FIELDS(), ENTITY_FIELD, ...VALIDITY], columns: BASE_COLUMNS, ...extra,
});
const attrs = (row: Row | null) => ((row?.attributes ?? {}) as Row);
const pick = (payload: Record<string, unknown>, keys: string[]) => { const rest = { ...payload }; for (const k of keys) delete rest[k]; return rest; };

/**
 * POS-04 — Ubicación física («Establecimientos y lugares de trabajo»): empresa, código, denominación, tipo, país,
 * región, comuna, dirección, vigencia y estado. Los datos de ubicación viven en `attributes` (se conservan las demás claves).
 */
const WORKPLACE_ATTRS = ['tipo', 'paisId', 'regionId', 'comunaId', 'direccion'];
const workplaceDef = catDef('WORKPLACE', 'Ubicación física (establecimiento o lugar de trabajo)', {
  fields: [...BASE_FIELDS(), { ...ENTITY_FIELD, label: 'Empresa', required: true },
    { key: 'tipo', label: 'Tipo', type: 'select', staticOptions: Object.entries(WORKPLACE_KINDS).map(([value, label]) => ({ value, label })) },
    { key: 'paisId', label: 'País', type: 'select', options: { resource: '/countries' } },
    { key: 'regionId', label: 'Región', type: 'select', options: { resource: '/regions' }, filterBy: { field: 'paisId', prop: 'countryId' } },
    { key: 'comunaId', label: 'Comuna', type: 'select', options: { resource: '/communes' }, filterBy: { field: 'regionId', prop: 'regionId' } },
    { key: 'direccion', label: 'Dirección', type: 'text', maxLength: 300 }, ...VALIDITY],
  columns: [...BASE_COLUMNS.slice(0, 2), { key: 'attributes.tipo', label: 'Tipo', format: (v) => (v ? WORKPLACE_KINDS[String(v)] ?? String(v) : '—') },
    { key: 'attributes.comuna', label: 'Comuna', format: (v, r) => [v, r?.attributes?.region].filter(Boolean).join(', ') || '—' }, { key: 'attributes.direccion', label: 'Dirección', format: (v) => (v ? String(v) : '—') }, ...BASE_COLUMNS.slice(3)],
  toForm: (row) => Object.fromEntries(WORKPLACE_ATTRS.map((k) => [k, attrs(row)[k] == null ? '' : String(attrs(row)[k])])),
  toPayload: (payload, form, row) => ({ ...pick(payload, WORKPLACE_ATTRS), attributes: { ...attrs(row), ...Object.fromEntries(WORKPLACE_ATTRS.map((k) => [k, form[k]?.trim() || null])) } }),
});

/**
 * POS-04 — Perfil de competencias: competencias del catálogo (buscar, agregar y quitar; sin duplicados y de la misma
 * empresa), cargo de referencia y aplicabilidad (modelo existente attributes.competencias / attributes.cargoReferencia).
 * Los cargos que usan el perfil se consultan en la columna «Cargos que usan el perfil».
 */
const PROFILE_ATTRS = ['competencyIds', 'cargoRefCodigo', 'aplicabilidad'];
const competencyProfileDef = catDef('COMPETENCY_PROFILE', 'Perfil de competencias', {
  fields: [...BASE_FIELDS(), ENTITY_FIELD,
    { key: 'competencyIds', label: 'Competencias del perfil', type: 'multiselect', options: { resource: '/position-catalogs/COMPETENCY' }, scopeByEntity: true },
    { key: 'cargoRefCodigo', label: 'Cargo de referencia', type: 'select', options: { resource: '/cargos', valueKey: 'code' } },
    { key: 'aplicabilidad', label: 'Aplicabilidad (régimen o condición)', type: 'text', maxLength: 200 }, ...VALIDITY],
  columns: [...BASE_COLUMNS.slice(0, 3),
    { key: 'attributes.competencias', label: 'Competencias del perfil', format: (v) => (Array.isArray(v) && v.length ? `${v.length}: ${codes(v)}` : '—') },
    { key: 'attributes.cargoReferencia', label: 'Cargo · aplicabilidad', format: (v) => { const r = v as { codigo?: string; aplicabilidad?: string; funcionEstatutaria?: string; area?: string } | null; return r?.codigo ? [r.codigo, r.funcionEstatutaria ?? r.area, r.aplicabilidad].filter(Boolean).join(' · ') : '—'; } },
    { key: 'cargosCompetency', label: 'Cargos que usan el perfil', format: codes }, ...BASE_COLUMNS.slice(3)],
  toForm: (row) => ({
    competencyIds: (Array.isArray(attrs(row).competencias) ? attrs(row).competencias : []).map((x: { id: string }) => x.id).filter(Boolean).join(','),
    cargoRefCodigo: attrs(row).cargoReferencia?.codigo ?? '', aplicabilidad: attrs(row).cargoReferencia?.aplicabilidad ?? '',
  }),
  toPayload: (payload, form, row) => {
    const prev = attrs(row), prevList: Row[] = Array.isArray(prev.competencias) ? prev.competencias : [];
    const ids = (form.competencyIds ?? '').split(',').filter(Boolean);
    const ref = form.cargoRefCodigo ? { ...(prev.cargoReferencia ?? {}), codigo: form.cargoRefCodigo, aplicabilidad: form.aplicabilidad?.trim() ?? '' } : null;
    return { ...pick(payload, PROFILE_ATTRS), attributes: { ...prev, competencias: ids.map((id) => prevList.find((x) => x.id === id) ?? { id }), cargoReferencia: ref } };
  },
});

export const MASTER: Record<MasterKind, MasterDef> = {
  cargo: {
    label: 'Cargo', resource: '/cargos', historyEntity: 'Cargo',
    columns: [...BASE_COLUMNS.slice(0, 3), { key: 'competencyItems', label: 'Competencias', format: (v) => (Array.isArray(v) && v.length ? v.map((x: { code: string }) => x.code).join(', ') : '—') },
      { key: 'educationRequirementItems', label: 'Requisitos de formación', format: (v) => (Array.isArray(v) && v.length ? v.map((x: { code: string }) => x.code).join(', ') : '—') }, ...BASE_COLUMNS.slice(3)],
    fields: [...BASE_FIELDS(),
      { key: 'occupationalFamilyId', label: 'Familia ocupacional', type: 'select', options: cat('OCCUPATIONAL_FAMILY') },
      { key: 'classificationId', label: 'Clasificación del cargo', type: 'select', options: cat('CARGO_CLASSIFICATION') },
      { key: 'responsibilityLevelId', label: 'Nivel de responsabilidad', type: 'select', options: cat('RESPONSIBILITY_LEVEL') },
      { key: 'professionalCategoryId', label: 'Categoría profesional', type: 'select', options: cat('PROFESSIONAL_CATEGORY') },
      { key: 'competencyProfileId', label: 'Perfil de competencias', type: 'select', options: cat('COMPETENCY_PROFILE'),
        // DOC-19070: el perfil propone sus competencias (attributes.competencias); se suman a las marcadas, sin quitar ninguna.
        fills: { target: 'competencyIds', attribute: 'competencias', hint: 'Al elegir el perfil se cargan sus competencias; al reemplazarlo se quitan las del perfil anterior y se conservan las agregadas manualmente.' } },
      // MNT-01b: asociación estructurada a los catálogos; los textos libres se conservan como detalle (sin pérdida).
      { key: 'competencyIds', label: 'Competencias (catálogo)', type: 'multiselect', options: { resource: '/position-catalogs/COMPETENCY' } },
      { key: 'competencies', label: 'Competencias — detalle en texto libre', type: 'textarea', maxLength: 1000 },
      { key: 'educationRequirementIds', label: 'Requisitos de formación (catálogo)', type: 'multiselect', options: { resource: '/position-catalogs/EDUCATION_REQUIREMENT' } },
      { key: 'educationRequirements', label: 'Requisitos de formación — detalle en texto libre', type: 'textarea', maxLength: 500 }, ...VALIDITY],
  },
  costCenter: {
    label: 'Centro de costo', resource: '/cost-centers', historyEntity: 'CostCenter',
    columns: [{ key: 'code', label: 'Código' }, { key: 'name', label: 'Denominación' }, { key: 'accountingCode', label: 'Cuenta contable' }, { key: 'legalEntity.name', label: 'Entidad legal' },
      { key: 'parent.name', label: 'Centro padre' }, { key: 'effectiveFrom', label: 'Desde', format: day }, { key: 'status', label: 'Estado', render: statusBadge }],
    fields: [...BASE_FIELDS(),
      { key: 'legalEntityId', label: 'Entidad legal (vacío = todas)', type: 'select', options: { resource: '/legal-entities' } },
      { key: 'parentId', label: 'Centro de costo padre', type: 'select', options: { resource: '/cost-centers' } },
      { key: 'accountingCode', label: 'Centro de costo contable (contabilización de remuneraciones)', type: 'text', maxLength: 50 },
      { key: 'responsibleUnitId', label: 'Unidad responsable', type: 'select', options: { resource: '/org-units?status=ACTIVE', labelKey: 'name' } }, ...VALIDITY],
  },
  band: {
    label: 'Banda salarial', resource: '/salary-bands', historyEntity: 'SalaryBand',
    columns: [{ key: 'code', label: 'Código' }, { key: 'name', label: 'Denominación' }, { key: 'currency', label: 'Moneda' },
      { key: 'range', label: 'Mínimo / referencial / máximo', render: (r) => `${Number(r.minValue).toLocaleString('es-CL')} / ${Number(r.referenceValue).toLocaleString('es-CL')} / ${Number(r.maxValue).toLocaleString('es-CL')}` },
      { key: 'periodicity', label: 'Periodicidad' }, { key: 'family', label: 'Familia / grado', render: (r) => [r.occupationalFamily?.name, r.grade?.name].filter(Boolean).join(' · ') || '—' },
      { key: 'effectiveFrom', label: 'Desde', format: day }, { key: 'status', label: 'Estado', render: statusBadge }],
    fields: [{ key: 'code', label: 'Código', type: 'text', required: true, maxLength: 50 }, { key: 'name', label: 'Denominación', type: 'text', required: true, maxLength: 150 },
      { key: 'legalEntityId', label: 'Empresa (vacío = todas)', type: 'select', options: { resource: '/legal-entities' } },
      { key: 'currency', label: 'Moneda', type: 'select', staticOptions: ['CLP', 'UF', 'USD', 'EUR'].map((v) => ({ value: v, label: v })) },
      { key: 'minValue', label: 'Valor mínimo', type: 'number', required: true }, { key: 'referenceValue', label: 'Valor referencial', type: 'number', required: true }, { key: 'maxValue', label: 'Valor máximo', type: 'number', required: true },
      { key: 'periodicity', label: 'Periodicidad', type: 'select', staticOptions: [{ value: 'MENSUAL', label: 'Mensual' }, { value: 'ANUAL', label: 'Anual' }, { value: 'HORA', label: 'Por hora' }] },
      { key: 'referenceWeeklyHours', label: 'Jornada de referencia (horas semanales)', type: 'number' },
      { key: 'occupationalFamilyId', label: 'Familia ocupacional', type: 'select', options: cat('OCCUPATIONAL_FAMILY') },
      { key: 'gradeId', label: 'Nivel o grado', type: 'select', options: cat('GRADE') }, ...VALIDITY],
  },
  profession: {
    label: 'Profesión', resource: '/position-catalogs/PROFESSION', historyEntity: 'PositionCatalogItem',
    columns: [...BASE_COLUMNS.slice(0, 3), { key: '_count.specialtiesOfProfession', label: 'Especialidades asociadas' }, ...BASE_COLUMNS.slice(3)],
    fields: [...BASE_FIELDS(), ...VALIDITY],
  },
  specialty: {
    label: 'Especialidad', resource: '/position-catalogs/PROFESSIONAL_SPECIALTY', historyEntity: 'PositionCatalogItem',
    // PROF-ESP-01: la profesión principal (parentId) queda siempre asociada; las demás profesiones se administran en
    // «Asociaciones profesión – especialidad». El alcance define si es específica, exclusiva o transversal.
    columns: [{ key: 'parent.name', label: 'Profesión principal' },
      { key: 'professionsOfSpecialty', label: 'Profesiones asociadas (activas)', format: (v) => (Array.isArray(v) && v.length ? v.map((x: { profession?: { name?: string } }) => x.profession?.name).filter(Boolean).join('; ') : '—') },
      { key: 'attributes.alcance', label: 'Alcance', format: (_v, r) => SPECIALTY_SCOPES[specialtyScope(r)] }, ...BASE_COLUMNS],
    fields: [{ key: 'parentId', label: 'Profesión principal', type: 'select', required: true, options: cat('PROFESSION') },
      { key: 'alcance', label: 'Alcance de la especialidad', type: 'select', staticOptions: Object.entries(SPECIALTY_SCOPES).map(([value, label]) => ({ value, label })) }, ...BASE_FIELDS(), ...VALIDITY],
    toForm: (row) => ({ alcance: specialtyScope(row) }),
    toPayload: (payload, form, row) => ({ ...pick(payload, ['alcance']), attributes: { ...attrs(row), alcance: form.alcance || 'ESPECIFICA' } }),
  },
  requirement: {
    label: 'Requisito o habilitación', resource: '/position-catalogs/PROFESSIONAL_REQUIREMENT', historyEntity: 'PositionCatalogItem',
    columns: BASE_COLUMNS, fields: [...BASE_FIELDS(), ...VALIDITY],
  },
  positionType: catDef('POSITION_TYPE', 'Tipo de posición', { protected: true }),
  family: catDef('OCCUPATIONAL_FAMILY', 'Familia ocupacional'),
  responsibility: catDef('RESPONSIBILITY_LEVEL', 'Nivel de responsabilidad'),
  grade: catDef('GRADE', 'Grado o clasificación'),
  workplace: workplaceDef,
  workdayModality: catDef('WORKDAY_MODALITY', 'Modalidad de jornada', { protected: true }),
  classification: catDef('CARGO_CLASSIFICATION', 'Clasificación del cargo'),
  profCategory: catDef('PROFESSIONAL_CATEGORY', 'Categoría profesional'),
  competencyProfile: competencyProfileDef,
};

/** Clase de maestro de un catálogo de posiciones (para sus accesos «+ Nuevo» / «Ver»). */
export const KIND_BY_CATALOG: Record<string, MasterKind> = Object.fromEntries(
  (Object.entries(MASTER) as Array<[MasterKind, MasterDef]>).filter(([, d]) => d.catalogType).map(([k, d]) => [d.catalogType!, k]));

/**
 * Creación rápida en un modal (no abandona el formulario de origen): mismos campos y servicio del
 * mantenedor; al guardar devuelve el registro creado para refrescar y seleccionar.
 */
export function QuickCreateModal({ kind, defaults, onCreated, onClose }: { kind: MasterKind; defaults?: Record<string, string>; onCreated: (row: { id: string }) => void; onClose: () => void }) {
  const def = MASTER[kind];
  const { cache } = useFieldOptions(def.fields);
  const [form, setForm] = useState(() => blankForm(def.fields, defaults));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setSaving(true);
    const payload = buildPayload(def.fields, form);
    try { onCreated(await api.post<{ id: string }>(def.resource, def.toPayload ? def.toPayload(payload, form, null, cache) : payload)); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo crear el registro'); }
    finally { setSaving(false); }
  };
  return (
    <Modal title={`Nuevo · ${def.label}`} subtitle="se agrega al mantenedor y queda seleccionado" onClose={onClose}>
      {error && <p className="error">{error}</p>}
      <form className="form-grid" onSubmit={submit}>
        <MaintainerFields fields={def.fields} form={form} setForm={setForm} options={cache} />
        <div className="form-actions row-actions">
          <button type="submit" disabled={saving}>Crear y seleccionar</button>
          <button type="button" onClick={onClose} disabled={saving}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

/** Detalle del registro seleccionado (datos y su historial). */
export function RecordDetailModal({ kind, row, onClose }: { kind: MasterKind; row: Record<string, any>; onClose: () => void }) {
  const def = MASTER[kind];
  const value = (k: string) => k.split('.').reduce<any>((a, x) => (a == null ? a : a[x]), row);
  return (
    <Modal title={`${def.label} · ${row.code ?? ''} ${row.name ?? ''}`} onClose={onClose}>
      <table className="table">
        <tbody>{def.columns.map((c) => <tr key={c.key}><th style={{ width: '30%' }}>{c.label}</th><td>{c.render ? c.render(row) : c.format ? c.format(value(c.key), row) : String(value(c.key) ?? '—')}</td></tr>)}</tbody>
      </table>
      <h4>Historial</h4>
      <HistoryTable entity={def.historyEntity} id={row.id} />
    </Modal>
  );
}
