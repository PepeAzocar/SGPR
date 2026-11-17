import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { Modal } from './Modal';
import { blankForm, buildPayload, HistoryTable, MaintainerFields, STATUS_OPTIONS, useFieldOptions, type ColumnConfig, type FieldConfig } from './OrgMaintainer';

/**
 * POS-01 — Definición única de los mantenedores maestros (cargos, centros de costo, bandas salariales,
 * profesiones, especialidades y requisitos/habilitaciones): la usan sus mantenedores y la creación
 * rápida desde Posiciones, con los mismos campos, validaciones y servicios.
 */
export type MasterKind = 'cargo' | 'costCenter' | 'band' | 'profession' | 'specialty' | 'requirement';
export interface MasterDef { label: string; resource: string; historyEntity: string; fields: FieldConfig[]; columns: ColumnConfig[] }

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
        fills: { target: 'competencyIds', attribute: 'competencias', hint: 'Al elegir el perfil se agregan sus competencias a «Competencias (catálogo)»; puede quitar o agregar otras.' } },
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
    columns: [...BASE_COLUMNS.slice(0, 3), { key: '_count.children', label: 'Especialidades' }, ...BASE_COLUMNS.slice(3)],
    fields: [...BASE_FIELDS(), ...VALIDITY],
  },
  specialty: {
    label: 'Especialidad', resource: '/position-catalogs/PROFESSIONAL_SPECIALTY', historyEntity: 'PositionCatalogItem',
    columns: [{ key: 'parent.name', label: 'Profesión' }, ...BASE_COLUMNS],
    fields: [{ key: 'parentId', label: 'Profesión', type: 'select', required: true, options: cat('PROFESSION') }, ...BASE_FIELDS(), ...VALIDITY],
  },
  requirement: {
    label: 'Requisito o habilitación', resource: '/position-catalogs/PROFESSIONAL_REQUIREMENT', historyEntity: 'PositionCatalogItem',
    columns: BASE_COLUMNS, fields: [...BASE_FIELDS(), ...VALIDITY],
  },
};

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
    try { onCreated(await api.post<{ id: string }>(def.resource, buildPayload(def.fields, form))); }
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
