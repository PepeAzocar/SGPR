import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage, STATUS_OPTIONS, type ColumnConfig, type FieldConfig } from '../components/OrgMaintainer';

function fmtDate(value: unknown): string {
  return value ? new Date(String(value)).toLocaleDateString('es-CL') : '-';
}

function statusBadge(row: any) {
  const active = row.status === 'ACTIVE';
  return <span className={`badge ${active ? 'active' : 'terminated'}`}>{active ? 'Activo' : 'Inactivo'}</span>;
}

const columns: ColumnConfig[] = [
  { key: 'code', label: 'Código' },
  { key: 'name', label: 'Nombre' },
  { key: 'description', label: 'Descripción' },
  { key: 'effectiveFrom', label: 'Vigencia desde', format: fmtDate },
  { key: 'status', label: 'Estado', render: statusBadge },
];

const fields: FieldConfig[] = [
  { key: 'code', label: 'Código', type: 'text', required: true, maxLength: 50 },
  { key: 'name', label: 'Nombre', type: 'text', required: true, maxLength: 150 },
  { key: 'description', label: 'Descripción', type: 'textarea', maxLength: 500 },
  { key: 'occupationalFamilyId', label: 'Familia ocupacional', type: 'select', options: { resource: '/position-catalogs/OCCUPATIONAL_FAMILY?status=ACTIVE', labelKey: 'name' } },
  { key: 'classificationId', label: 'Clasificación del cargo', type: 'select', options: { resource: '/position-catalogs/CARGO_CLASSIFICATION?status=ACTIVE', labelKey: 'name' } },
  { key: 'responsibilityLevelId', label: 'Nivel de responsabilidad', type: 'select', options: { resource: '/position-catalogs/RESPONSIBILITY_LEVEL?status=ACTIVE', labelKey: 'name' } },
  { key: 'professionalCategoryId', label: 'Categoría profesional', type: 'select', options: { resource: '/position-catalogs/PROFESSIONAL_CATEGORY?status=ACTIVE', labelKey: 'name' } },
  { key: 'competencyProfileId', label: 'Perfil de competencias', type: 'select', options: { resource: '/position-catalogs/COMPETENCY_PROFILE?status=ACTIVE', labelKey: 'name' } },
  { key: 'educationRequirements', label: 'Requisitos de formación', type: 'textarea', maxLength: 500 },
  { key: 'competencies', label: 'Competencias', type: 'textarea', maxLength: 1000 },
  { key: 'effectiveFrom', label: 'Vigencia desde', type: 'date', required: true },
  { key: 'effectiveTo', label: 'Vigencia hasta', type: 'date' },
  { key: 'status', label: 'Estado', type: 'select', staticOptions: STATUS_OPTIONS },
];

export function CargosPage() {
  const { user } = useAuth();
  return (
    <OrgMaintainerPage
      title="Cargos"
      resource="/cargos"
      columns={columns}
      fields={fields}
      canWrite={user?.role === 'ADMIN'}
    />
  );
}
