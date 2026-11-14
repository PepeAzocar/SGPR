import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage } from '../components/OrgMaintainer';
import { MASTER } from '../components/MasterData';

/** Mantenedor de Centros de Costos: mismo catálogo que usan Contratos y la contabilización de remuneraciones. */
export function CostCentersPage() {
  const { user } = useAuth();
  const d = MASTER.costCenter;
  return <OrgMaintainerPage title="Mantenedor de Centros de Costos" resource={d.resource} columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} orgKind="costCenter" canWrite={user?.role === 'ADMIN'} />;
}
