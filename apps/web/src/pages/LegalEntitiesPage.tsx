import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { CompanyLogoModal } from '../components/CompanyLogoModal';
import { OrgMaintainerPage, STATUS_OPTIONS, type ColumnConfig, type FieldConfig } from '../components/OrgMaintainer';

function fmtDate(value: unknown): string {
  return value ? new Date(String(value)).toLocaleDateString('es-CL') : '-';
}

function statusBadge(row: any) {
  const active = row.status === 'ACTIVE';
  return <span className={`badge ${active ? 'active' : 'terminated'}`}>{active ? 'Activo' : 'Inactivo'}</span>;
}

/** LM-2b: determina el tratamiento remuneracional de las licencias médicas según el régimen. */
const EMPLOYER_NATURES = [
  { value: 'SERVICIO_PUBLICO', label: 'Servicio público' }, { value: 'MUNICIPALIDAD', label: 'Municipalidad' }, { value: 'CORPORACION_MUNICIPAL', label: 'Corporación municipal' },
  { value: 'SLEP', label: 'Servicio Local de Educación Pública' }, { value: 'PARTICULAR_SUBVENCIONADO', label: 'Particular subvencionado' }, { value: 'ADMINISTRACION_DELEGADA', label: 'Administración delegada (DL 3.166)' }, { value: 'PRIVADO', label: 'Privado' }, { value: 'OTRO', label: 'Otro' },
];

const columns: ColumnConfig[] = [
  { key: 'code', label: 'Código' },
  { key: 'name', label: 'Nombre' },
  { key: 'rut', label: 'RUT' },
  { key: 'legalName', label: 'Razón social' },
  { key: 'effectiveFrom', label: 'Vigencia desde', format: fmtDate },
  { key: 'status', label: 'Estado', render: statusBadge },
];

const fields: FieldConfig[] = [
  { key: 'code', label: 'Código', type: 'text', required: true, maxLength: 50 },
  { key: 'name', label: 'Nombre', type: 'text', required: true, maxLength: 150 },
  { key: 'description', label: 'Descripción', type: 'textarea', maxLength: 500 },
  { key: 'rut', label: 'RUT', type: 'text', maxLength: 12 },
  { key: 'legalName', label: 'Razón social', type: 'text', maxLength: 200 },
  { key: 'address', label: 'Domicilio', type: 'text', maxLength: 300 },
  { key: 'city', label: 'Ciudad', type: 'text', maxLength: 100 },
  { key: 'legalRepresentativeName', label: 'Representante legal', type: 'text', maxLength: 200 },
  { key: 'legalRepresentativeRut', label: 'RUT representante legal', type: 'text', maxLength: 12 },
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true },
  { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' },
  { key: 'status', label: 'Estado', type: 'select', staticOptions: STATUS_OPTIONS },
  { key: 'employerNature', label: 'Naturaleza jurídica del empleador', type: 'select', staticOptions: EMPLOYER_NATURES },
];

/** LM-2: afiliación del empleador a CCAF y Ley 16.744 (fuente de la entidad pagadora de licencias). */
const AFFILIATION_LABEL: Record<string, string> = { AFILIADA: 'Afiliada a CCAF', SIN_AFILIACION: 'Sin afiliación a CCAF', MUTUAL: 'Mutualidad', ISL: 'ISL', ADMINISTRACION_DELEGADA: 'Administración delegada' };
const affiliationColumns: ColumnConfig[] = [
  { key: 'legalEntity', label: 'Empresa', render: (r) => r.legalEntity?.name },
  { key: 'kind', label: 'Tipo', format: (v) => (v === 'CCAF' ? 'CCAF' : 'Ley 16.744') },
  { key: 'status', label: 'Situación', format: (v) => AFFILIATION_LABEL[String(v)] ?? String(v) },
  { key: 'entity', label: 'Entidad', render: (r) => r.ccaf?.tradeName ?? r.ccaf?.legalName ?? r.mutuality?.tradeName ?? r.mutuality?.legalName ?? '—' },
  { key: 'effectiveFrom', label: 'Vigencia desde', format: fmtDate },
  { key: 'effectiveTo', label: 'Vigencia hasta', format: fmtDate },
];
const affiliationFields: FieldConfig[] = [
  { key: 'legalEntityId', label: 'Empresa', type: 'select', required: true, options: { resource: '/legal-entities' } },
  { key: 'kind', label: 'Tipo', type: 'select', required: true, staticOptions: [{ value: 'CCAF', label: 'CCAF' }, { value: 'LEY_16744', label: 'Seguro Ley 16.744' }] },
  { key: 'status', label: 'Situación', type: 'select', required: true, staticOptions: Object.entries(AFFILIATION_LABEL).map(([value, label]) => ({ value, label })) },
  { key: 'ccafId', label: 'CCAF (si está afiliada)', type: 'select', options: { resource: '/ccafs', labelKey: 'legalName' } },
  { key: 'mutualityId', label: 'Mutualidad (si corresponde)', type: 'select', options: { resource: '/mutualities', labelKey: 'legalName' } },
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true },
  { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' },
  { key: 'notes', label: 'Notas', type: 'textarea', maxLength: 500 },
];

export function LegalEntitiesPage() {
  const { user } = useAuth();
  // LOGO-01: «Logotipo corporativo» de cada empresa (consulta según acceso; cargar, reemplazar y eliminar: ADMIN).
  const [logoOf, setLogoOf] = useState<{ id: string; code: string; name: string } | null>(null);
  const withLogo: ColumnConfig[] = [...columns, { key: '__logo', label: 'Logotipo corporativo', render: (r) => (
    <button type="button" className="btn" style={{ whiteSpace: 'nowrap' }} onClick={() => setLogoOf({ id: r.id, code: r.code, name: r.legalName || r.name })}>Logotipo corporativo</button>) }];
  return (
    <>
      {logoOf && <CompanyLogoModal company={logoOf} canWrite={user?.role === 'ADMIN'} onClose={() => setLogoOf(null)} />}
      <OrgMaintainerPage
        title="Entidades legales"
        resource="/legal-entities"
        columns={withLogo}
        fields={fields}
        canWrite={user?.role === 'ADMIN'}
      />
      <OrgMaintainerPage
        title="Afiliación CCAF y Ley 16.744 del empleador"
        resource="/legal-entity-affiliations"
        columns={affiliationColumns}
        fields={affiliationFields}
        canWrite={user?.role === 'ADMIN'}
      />
    </>
  );
}
