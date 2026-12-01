import { initialTab } from '../api/masterData';
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { OrgMaintainerPage } from '../components/OrgMaintainer';
import { MASTER, type MasterKind } from '../components/MasterData';
import { ProfessionSpecialtyLinks } from '../components/ProfessionSpecialtyLinks';

/**
 * Mantenedor de Profesiones y Especialidades, y de requisitos y habilitaciones profesionales. Catálogos
 * universales (público y privado); describen lo que exige una posición, no la profesión del colaborador.
 */
export function ProfessionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  // PROF-ESP-01: «links» = asociaciones profesión ↔ especialidad (muchos a muchos).
  const [tab, setTab] = useState<MasterKind | 'links'>(() => initialTab<MasterKind | 'links'>('profession', ['profession', 'specialty', 'requirement', 'links']));
  const [professions, setProfessions] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [professionId, setProfessionId] = useState('');
  useEffect(() => { if (tab === 'specialty') api.get<typeof professions>('/position-catalogs/PROFESSION').then(setProfessions).catch(() => setProfessions([])); }, [tab]);
  const d = tab === 'links' ? null : MASTER[tab];
  return (
    <div className="page">
      <div className="card">
        <label>Catálogo{' '}
          <select value={tab} onChange={(e) => setTab(e.target.value as MasterKind | 'links')}>
            <option value="profession">Profesiones</option><option value="specialty">Especialidades profesionales</option><option value="requirement">Requisitos y habilitaciones profesionales</option><option value="links">Asociaciones profesión – especialidad</option>
          </select>
        </label>{' '}
        {tab === 'specialty' && <label>Profesión{' '}<select value={professionId} onChange={(e) => setProfessionId(e.target.value)}><option value="">Todas</option>{professions.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>}
        <p className="hint">Catálogos universales, aplicables a empresas públicas y privadas. Una profesión puede tener varias especialidades y una especialidad puede asociarse a varias profesiones (específica), a una sola (exclusiva) o a cualquiera (transversal); cada especialidad conserva su profesión principal. Un registro con relaciones no se elimina: se desactiva.</p>
      </div>
      {d ? <OrgMaintainerPage key={tab} title={tab === 'profession' ? 'Profesiones' : tab === 'specialty' ? 'Especialidades profesionales' : 'Requisitos y habilitaciones profesionales'}
        resource={d.resource} listResource={tab === 'specialty' && professionId ? `${d.resource}?professionId=${professionId}` : undefined}
        columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} canWrite={canWrite} toForm={d.toForm} toPayload={d.toPayload} />
        : <ProfessionSpecialtyLinks canWrite={canWrite} />}
    </div>
  );
}
