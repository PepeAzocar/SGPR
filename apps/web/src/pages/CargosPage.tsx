import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage } from '../components/OrgMaintainer';
import { MASTER } from '../components/MasterData';

/** Mantenedor de Cargos (un cargo puede asociarse a múltiples posiciones; con relaciones solo se desactiva). */
export function CargosPage() {
  const { user } = useAuth();
  const d = MASTER.cargo;
  return <OrgMaintainerPage title="Mantenedor de Cargos" resource={d.resource} columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} orgKind="cargo" canWrite={user?.role === 'ADMIN'} />;
}
