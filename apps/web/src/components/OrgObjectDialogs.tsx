import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { Modal } from './Modal';
import { todayCivil } from '../lib/datetime';

/**
 * ORG-DEL — Diálogos para administrar objetos de la estructura organizacional:
 * «Eliminar…» (con análisis de impacto y alternativas) y «Trasladar…» (modificar jerarquía de una unidad).
 * Una sola confirmación explícita; el servidor vuelve a validar todo en una transacción atómica.
 */
export type OrgKind = 'unit' | 'costCenter' | 'workplace' | 'cargo' | 'position';
type Mode = 'DELETE' | 'CASCADE' | 'REASSIGN' | 'DEACTIVATE';
interface Impact {
  tipo: OrgKind; tipoEtiqueta: string; id: string; codigo: string | null; nombre: string; estado: string;
  subordinados: Array<{ tipo: OrgKind; id: string; codigo: string | null; nombre: string; estado: string }>;
  referenciasEstructurales: Array<{ etiqueta: string; cantidad: number }>;
  referenciasProtegidas: Array<{ etiqueta: string; cantidad: number; objeto: string }>;
  contratosVigentes: number;
  historialPropio?: number;
  opciones: { eliminar: boolean; eliminarConSubordinados: boolean; reasignar: boolean; desactivar: boolean; trasladar: boolean };
  destinosReasignacion: Array<{ id: string; codigo: string | null; nombre: string }>;
  destinosTraslado: Array<{ id: string | null; codigo: string | null; nombre: string; nivel: number }>;
  mensajes: string[];
}
const today = () => todayCivil();
const errText = (e: unknown) => (e instanceof ApiError ? [e.message, ...e.details].join(' · ') : (e as Error).message);
const OBJ_LABEL: Record<string, string> = { objeto: 'el objeto', subordinados: 'sus subordinados', posiciones: 'sus posiciones' };
const SUB_LABEL: Record<OrgKind, string> = { unit: 'unidad', costCenter: 'centro de costo', workplace: 'establecimiento', cargo: 'cargo', position: 'posición' };

export function OrgDeleteDialog({ kind, id, onClose, onDone }: { kind: OrgKind; id: string; onClose: () => void; onDone: (message: string) => void }) {
  const [imp, setImp] = useState<Impact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode | ''>('');
  const [target, setTarget] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Impact>(`/org-objects/${kind}/${id}/impact`).then((r) => {
      setImp(r);
      // Solo la eliminación simple (sin subordinados) se preselecciona: eliminar o trasladar subordinados exige
      // que el usuario elija la alternativa expresamente.
      setMode(r.opciones.eliminar ? 'DELETE' : '');
    }).catch((e) => setError(errText(e)));
  }, [kind, id]);

  async function confirm() {
    if (!imp || !mode) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<Record<string, unknown>>(`/org-objects/${kind}/${id}/execute`, { mode, targetId: mode === 'REASSIGN' ? target : null, date: mode === 'DEACTIVATE' ? date : null });
      const parts = Object.entries(r).filter(([k, v]) => typeof v === 'number' && v > 0 && k !== 'ok').map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`);
      onDone(`${mode === 'DEACTIVATE' ? 'Desactivado' : 'Listo'}: ${imp.tipoEtiqueta} ${imp.codigo ?? imp.nombre}. ${parts.join(' · ')}`);
    } catch (e) { setError(errText(e)); setBusy(false); }
  }

  const title = imp ? `Eliminar ${imp.tipoEtiqueta}` : 'Eliminar';
  const o = imp?.opciones;
  const none = o && !o.eliminar && !o.eliminarConSubordinados && !o.reasignar && !o.desactivar;
  return (
    <Modal title={title} subtitle={imp ? `${imp.codigo ?? ''} ${imp.nombre}` : undefined} onClose={onClose}>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!imp && !error && <p>Analizando dependencias…</p>}
      {imp && (
        <div style={{ display: 'grid', gap: 10 }}>
          <p><strong>{imp.codigo ?? ''} {imp.nombre}</strong> <span className="subtitle">({imp.estado === 'ACTIVE' ? 'activo' : 'inactivo'})</span></p>
          {imp.subordinados.length > 0 && (
            <div><strong>Subordinados ({imp.subordinados.length}):</strong>
              <ul style={{ maxHeight: 140, overflow: 'auto', margin: '4px 0' }}>{imp.subordinados.slice(0, 60).map((s) => <li key={s.id}>{SUB_LABEL[s.tipo]} {s.codigo ?? ''} {s.nombre}{s.estado !== 'ACTIVE' ? ' (inactivo)' : ''}</li>)}{imp.subordinados.length > 60 && <li>… y {imp.subordinados.length - 60} más</li>}</ul>
            </div>
          )}
          {imp.referenciasEstructurales.length > 0 && (
            <div><strong>Asignaciones que se ajustarán:</strong><ul style={{ margin: '4px 0' }}>{imp.referenciasEstructurales.map((r) => <li key={r.etiqueta}>{r.cantidad} {r.etiqueta}</li>)}</ul></div>
          )}
          {imp.referenciasProtegidas.length > 0 && (
            <div><strong>Información que debe conservarse:</strong><ul style={{ margin: '4px 0' }}>{imp.referenciasProtegidas.map((r, i) => <li key={i}>{r.cantidad} {r.etiqueta} en {OBJ_LABEL[r.objeto] ?? r.objeto}</li>)}</ul></div>
          )}
          {!!imp.historialPropio && (o?.eliminar || o?.eliminarConSubordinados || o?.reasignar) && (
            <p className="subtitle" style={{ margin: 0 }}>Al eliminar se quitan también {imp.historialPropio} registro(s) de historial de versiones generados por la creación o edición; su copia íntegra queda en la bitácora de datos maestros.</p>
          )}
          {imp.mensajes.map((m) => <p key={m} className="subtitle" style={{ margin: 0 }}>{m}</p>)}
          {none ? <p><strong>No hay operaciones disponibles para este objeto.</strong></p> : (
            <fieldset style={{ border: '1px solid var(--border, #ddd)', borderRadius: 6, padding: 10 }}>
              <legend>¿Qué desea hacer?</legend>
              {o!.eliminar && <label style={{ display: 'block' }}><input type="radio" name="m" checked={mode === 'DELETE'} onChange={() => setMode('DELETE')} /> Eliminar definitivamente</label>}
              {o!.eliminarConSubordinados && <label style={{ display: 'block' }}><input type="radio" name="m" checked={mode === 'CASCADE'} onChange={() => setMode('CASCADE')} /> Eliminar junto con sus {imp.subordinados.length} subordinados (todos los listados arriba)</label>}
              {o!.reasignar && (
                <label style={{ display: 'block' }}><input type="radio" name="m" checked={mode === 'REASSIGN'} onChange={() => setMode('REASSIGN')} /> Trasladar sus dependencias a{' '}
                  <select value={target} onChange={(e) => { setTarget(e.target.value); setMode('REASSIGN'); }}><option value="">Seleccione…</option>{imp.destinosReasignacion.map((t) => <option key={t.id} value={t.id}>{t.codigo ?? ''} {t.nombre}</option>)}</select>{' '}y luego eliminar
                </label>
              )}
              {o!.desactivar && (
                <label style={{ display: 'block' }}><input type="radio" name="m" checked={mode === 'DEACTIVATE'} onChange={() => setMode('DEACTIVATE')} /> Desactivar (cierre de vigencia, conserva la historia){imp.subordinados.length ? ' junto con sus subordinados' : ''} al{' '}
                  <input type="date" value={date} onChange={(e) => { setDate(e.target.value); setMode('DEACTIVATE'); }} />
                </label>
              )}
            </fieldset>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancelar</button>
            {!none && <button type="button" className={mode === 'DEACTIVATE' || mode === 'REASSIGN' ? 'btn btn-primary' : 'btn btn-danger'} disabled={busy || !mode || (mode === 'REASSIGN' && !target)} onClick={confirm}>{busy ? 'Procesando…' : mode === 'DEACTIVATE' ? 'Confirmar desactivación' : mode === 'CASCADE' ? `Eliminar ${imp.subordinados.length + 1} objetos` : mode === 'DELETE' ? 'Eliminar definitivamente' : mode === 'REASSIGN' ? 'Trasladar y eliminar' : 'Seleccione una alternativa'}</button>}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function OrgMoveDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const [imp, setImp] = useState<Impact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parent, setParent] = useState<string>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<Impact>(`/org-objects/unit/${id}/impact`).then(setImp).catch((e) => setError(errText(e))); }, [id]);
  async function confirm() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ nuevoNivel: number; unidadesAjustadas: number }>(`/org-objects/unit/${id}/move`, { parentId: parent === '__ROOT__' ? null : parent });
      onDone(`Unidad trasladada (queda en N${r.nuevoNivel}${r.unidadesAjustadas ? `; ${r.unidadesAjustadas} subordinadas cambiaron de nivel` : ''}).`);
    } catch (e) { setError(errText(e)); setBusy(false); }
  }
  return (
    <Modal title="Trasladar unidad" subtitle={imp ? `${imp.codigo ?? ''} ${imp.nombre}` : undefined} onClose={onClose}>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!imp && !error && <p>Cargando…</p>}
      {imp && (
        <div style={{ display: 'grid', gap: 10 }}>
          <p>La unidad se mueve con todas sus dependencias ({imp.subordinados.filter((s) => s.tipo === 'unit').length} unidades y {imp.subordinados.filter((s) => s.tipo === 'position').length} posiciones). Sus contratos y su historia se conservan.</p>
          <label>Nueva unidad superior{' '}
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">Seleccione…</option>
              {imp.destinosTraslado.map((t) => <option key={t.id ?? '__ROOT__'} value={t.id ?? '__ROOT__'}>{t.id ? `N${t.nivel} · ${t.codigo ?? ''} ${t.nombre}` : t.nombre}</option>)}
            </select>
          </label>
          {imp.destinosTraslado.length === 0 && <p className="subtitle">No hay destinos compatibles (misma empresa, sin ciclos y dentro de los niveles aprobados).</p>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancelar</button>
            <button type="button" className="btn btn-primary" disabled={busy || !parent} onClick={confirm}>{busy ? 'Procesando…' : 'Confirmar traslado'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
