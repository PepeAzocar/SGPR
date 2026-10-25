import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage } from '../components/OrgMaintainer';
import { MASTER } from '../components/MasterData';

/** Mantenedor de Bandas Salariales (referencias; no reemplazan la remuneración pactada en el contrato). */
export function SalaryBandsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const d = MASTER.band;
  return <OrgMaintainerPage title="Mantenedor de Bandas Salariales" resource={d.resource} columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} canWrite={canWrite} />;
}
