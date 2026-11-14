import { initialTab } from '../api/masterData';
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage } from '../components/OrgMaintainer';
import { MASTER, type MasterKind } from '../components/MasterData';

/**
 * Mantenedor de Profesiones y Especialidades, y de requisitos y habilitaciones profesionales. Catálogos
 * universales (público y privado); describen lo que exige una posición, no la profesión del colaborador.
 */
export function ProfessionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const [tab, setTab] = useState<MasterKind>(() => initialTab<MasterKind>('profession', ['profession', 'specialty', 'requirement']));
  const [professions, setProfessions] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [professionId, setProfessionId] = useState('');
  useEffect(() => { if (tab === 'specialty') api.get<typeof professions>('/position-catalogs/PROFESSION').then(setProfessions).catch(() => setProfessions([])); }, [tab]);
  const d = MASTER[tab];
  return (
    <div className="page">
      <div className="card">
        <label>Catálogo{' '}
          <select value={tab} onChange={(e) => setTab(e.target.value as MasterKind)}>
            <option value="profession">Profesiones</option><option value="specialty">Especialidades profesionales</option><option value="requirement">Requisitos y habilitaciones profesionales</option>
          </select>
        </label>{' '}
        {tab === 'specialty' && <label>Profesión{' '}<select value={professionId} onChange={(e) => setProfessionId(e.target.value)}><option value="">Todas</option>{professions.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>}
        <p className="hint">Catálogos universales, aplicables a empresas públicas y privadas. Cada especialidad pertenece a una profesión; una profesión puede tener varias especialidades. Un registro con relaciones no se elimina: se desactiva.</p>
      </div>
      <OrgMaintainerPage key={tab} title={tab === 'profession' ? 'Profesiones' : tab === 'specialty' ? 'Especialidades profesionales' : 'Requisitos y habilitaciones profesionales'}
        resource={d.resource} listResource={tab === 'specialty' && professionId ? `${d.resource}?parentId=${professionId}` : undefined}
        columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} canWrite={canWrite} />
    </div>
  );
}
