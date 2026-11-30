import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { fillIds, OrgMaintainerPage, replaceIds, type FieldAddon } from '../components/OrgMaintainer';
import { MASTER, QuickCreateModal, RecordDetailModal, type MasterKind } from '../components/MasterData';
import { findByResource, useMasterRegistry } from '../api/masterData';

/** POS-04: catálogos auxiliares del cargo con accesos «+ Nuevo» (ventana emergente) y «Ver». */
const AUX: Record<string, MasterKind> = { occupationalFamilyId: 'family', classificationId: 'classification', responsibilityLevelId: 'responsibility', professionalCategoryId: 'profCategory', competencyProfileId: 'competencyProfile' };

/** Mantenedor de Cargos (un cargo puede asociarse a múltiples posiciones; con relaciones solo se desactiva). */
export function CargosPage() {
  const { user } = useAuth();
  const d = MASTER.cargo;
  const reg = useMasterRegistry();
  const [quick, setQuick] = useState<{ kind: MasterKind; key: string; form: Record<string, string>; setForm: (f: Record<string, string>) => void; reload: () => void; options: Record<string, any[]> } | null>(null);
  const [view, setView] = useState<{ kind: MasterKind; row: Record<string, unknown> } | null>(null);
  // Empresa activa (selector general) como empresa sugerida del registro nuevo.
  const activeCompany = () => { try { return localStorage.getItem('gpr_company') ?? ''; } catch { return ''; } };
  const addon: FieldAddon = (f, form, setForm, reload, options) => {
    const kind = AUX[f.key];
    if (!kind) return null;
    const cur = (options[f.key] ?? []).find((o) => o.id === form[f.key]);
    const canCreate = !MASTER[kind].protected && !!findByResource(reg, MASTER[kind].resource)?.can.create;
    return (<>
      {canCreate && <button type="button" style={{ flex: 'none', whiteSpace: 'nowrap' }} title={`Crear ${MASTER[kind].label.toLowerCase()}`} onClick={() => setQuick({ kind, key: f.key, form, setForm, reload, options })}>+ Nuevo</button>}
      <button type="button" style={{ flex: 'none', whiteSpace: 'nowrap' }} disabled={!cur} onClick={() => cur && setView({ kind, row: cur })}>Ver</button>
    </>);
  };
  const created = (row: { id: string }) => {
    if (!quick) return;
    const { key, form, setForm, reload, options } = quick;
    const next = { ...form, [key]: row.id };
    // Perfil nuevo: se cargan sus competencias y se quitan las del perfil anterior (las manuales se conservan).
    if (key === 'competencyProfileId') next.competencyIds = replaceIds(form.competencyIds ?? '', fillIds((options[key] ?? []).find((o) => o.id === form[key]), 'competencias'), fillIds(row, 'competencias'));
    setForm(next);
    reload();
    setQuick(null);
  };
  return (<>
    <OrgMaintainerPage title="Mantenedor de Cargos" resource={d.resource} columns={d.columns} fields={d.fields} historyEntity={d.historyEntity} orgKind="cargo" canWrite={user?.role === 'ADMIN'} fieldAddon={addon} />
    {quick && <QuickCreateModal kind={quick.kind} defaults={activeCompany() ? { legalEntityId: activeCompany() } : {}} onCreated={created} onClose={() => setQuick(null)} />}
    {view && <RecordDetailModal kind={view.kind} row={view.row} onClose={() => setView(null)} />}
  </>);
}
