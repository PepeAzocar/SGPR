import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { todayCivil } from '../lib/datetime';

/**
 * ORG-IMP — Exportar e importar estructuras organizacionales (paquete GPR-ESTRUCTURA-1).
 * Flujo de importación: elegir archivo → revisar la previsualización → confirmar → importar.
 * La importación solo crea registros; lo que ya existe igual se reutiliza y cualquier diferencia la bloquea.
 */
type Counts = { crear: number; existe: number; conflicto: number };
type Item = { seccion: string; codigo: string; estado: 'CREAR' | 'EXISTE' | 'CONFLICTO'; detalle?: string };
type Plan = { formato: string; huella: string; empresa: { code: string; name: string; existe: boolean }; resumen: Record<string, Counts>; conflictos: Item[]; advertencias: string[]; items: Item[]; ejecutable: boolean };
type Result = { ok: boolean; empresa: { id: string; code: string; name: string }; creados: number; reutilizados: number; completados: number; verificacion: Record<string, Counts> };

const SECTION_LABEL: Record<string, string> = {
  empresa: 'Empresa', niveles: 'Denominación de niveles', centrosCosto: 'Centros de costo', unidades: 'Unidades organizacionales',
  establecimientos: 'Establecimientos', cargos: 'Cargos', posiciones: 'Posiciones', responsablesCC: 'Unidad responsable de centros de costo',
};
const today = () => todayCivil();

export function OrgImportPage() {
  const { user } = useAuth();
  const canImport = user?.role === 'ADMIN';
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [exportLe, setExportLe] = useState('');
  const [excludeTest, setExcludeTest] = useState(true);
  const [fileName, setFileName] = useState('');
  const [pkg, setPkg] = useState<unknown>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { api.get<LegalEntity[]>('/legal-entities').then((r) => { setEntities(r); if (r.length) setExportLe(r[0].id); }).catch(() => setEntities([])); }, []);
  const err = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);

  async function doExport() {
    setMsg(null);
    try {
      const data = await api.get<{ empresa: { code: string } }>(`/org-import/export?legalEntityId=${encodeURIComponent(exportLe)}&excluir=${excludeTest ? 'PRUEBA' : ''}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `estructura_${data.empresa.code}_${today()}.json`;
      a.click(); URL.revokeObjectURL(a.href);
      setMsg({ ok: true, text: 'Archivo de estructura descargado. Úselo en «Importar estructura» del GPR de destino.' });
    } catch (e) { setMsg({ ok: false, text: err(e) }); }
  }

  async function onFile(f: File | undefined) {
    setPlan(null); setResult(null); setConfirmed(false); setMsg(null); setPkg(null); setFileName(f?.name ?? '');
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      setPkg(parsed); setBusy(true);
      setPlan(await api.post<Plan>('/org-import/preview', { paquete: parsed }));
    } catch (e) { setMsg({ ok: false, text: e instanceof SyntaxError ? 'El archivo no es un JSON válido' : err(e) }); }
    finally { setBusy(false); }
  }

  async function doImport() {
    if (!plan || !pkg) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api.post<Result>('/org-import/apply', { paquete: pkg, huella: plan.huella });
      setResult(r); setPlan(null); setConfirmed(false);
      setMsg({ ok: true, text: `Importación terminada: ${r.creados} registros creados, ${r.reutilizados} ya existentes reutilizados, ${r.completados} responsables de centro de costo completados.` });
    } catch (e) { setMsg({ ok: false, text: err(e) + ' — Puede volver a importar el mismo archivo: lo ya creado se reutiliza sin duplicarse.' }); }
    finally { setBusy(false); }
  }

  const totals = plan ? Object.values(plan.resumen).reduce((a, c) => ({ crear: a.crear + c.crear, existe: a.existe + c.existe, conflicto: a.conflicto + c.conflicto }), { crear: 0, existe: 0, conflicto: 0 }) : null;

  return (
    <div className="page">
      <div className="page-header"><h1>Importar / Exportar estructura organizacional</h1></div>
      {msg && <div className={msg.ok ? 'alert alert-success' : 'alert alert-error'} role="status">{msg.text}</div>}

      <div className="card">
        <h2>1. Exportar estructura</h2>
        <p className="subtitle">Genera un archivo con la empresa, sus niveles, centros de costo, unidades, establecimientos, cargos y posiciones. No incluye personas, contratos ni nómina.</p>
        <label>Empresa <select value={exportLe} onChange={(e) => setExportLe(e.target.value)}>{entities.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></label>{' '}
        <label><input type="checkbox" checked={excludeTest} onChange={(e) => setExcludeTest(e.target.checked)} /> Excluir registros de prueba (códigos que comienzan con PRUEBA)</label>{' '}
        <button className="btn" disabled={!exportLe} onClick={doExport}>Descargar archivo</button>
      </div>

      <div className="card">
        <h2>2. Importar estructura</h2>
        {!canImport ? <p>La importación la realiza un administrador de GPR.</p> : (
          <>
            <p className="subtitle">Elija el archivo de estructura. Primero verá qué se va a crear; nada se graba hasta que confirme. Solo se crean registros nuevos: no se modifica ni elimina información existente.</p>
            <label>Archivo de estructura (.json) <input type="file" accept=".json,application/json" onChange={(e) => void onFile(e.target.files?.[0])} /></label>
            {busy && <p>Procesando…</p>}
            {plan && totals && (
              <>
                <h3>Previsualización: {plan.empresa.name} ({plan.empresa.code}) {plan.empresa.existe ? '· la empresa ya existe' : '· empresa nueva'}</h3>
                <table className="table">
                  <thead><tr><th>Sección</th><th>Por crear</th><th>Ya existen iguales</th><th>Conflictos</th></tr></thead>
                  <tbody>
                    {Object.entries(plan.resumen).filter(([, c]) => c.crear + c.existe + c.conflicto > 0).map(([s, c]) => (
                      <tr key={s}><td>{SECTION_LABEL[s] ?? s}</td><td>{c.crear}</td><td>{c.existe}</td><td style={c.conflicto ? { color: '#b91c1c', fontWeight: 600 } : undefined}>{c.conflicto}</td></tr>
                    ))}
                    <tr><td><strong>Total</strong></td><td><strong>{totals.crear}</strong></td><td><strong>{totals.existe}</strong></td><td><strong>{totals.conflicto}</strong></td></tr>
                  </tbody>
                </table>
                {plan.conflictos.length > 0 && (
                  <>
                    <h3>Conflictos (impiden importar)</h3>
                    <ul>{plan.conflictos.map((c) => <li key={c.seccion + c.codigo}>{SECTION_LABEL[c.seccion] ?? c.seccion} {c.codigo}: {c.detalle}</li>)}</ul>
                  </>
                )}
                {plan.advertencias.length > 0 && <ul className="subtitle">{plan.advertencias.map((a) => <li key={a}>{a}</li>)}</ul>}
                {plan.ejecutable && totals.crear === 0 && <p><strong>Todo el contenido del archivo ya existe en este GPR. No hay nada que importar.</strong></p>}
                {plan.ejecutable && totals.crear > 0 && (
                  <>
                    <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> Revisé la previsualización y autorizo crear estos {totals.crear} registros en este GPR.</label>{' '}
                    <button className="btn btn-primary" disabled={!confirmed || busy} onClick={doImport}>Importar ahora</button>
                  </>
                )}
                <p className="subtitle">Archivo: {fileName} · huella {plan.huella.slice(0, 12)}…</p>
              </>
            )}
            {result && (
              <p>Empresa <strong>{result.empresa.name}</strong> lista. Véala en el <Link to="/org-designer">Diseñador Organizacional</Link> (elija la empresa arriba y use «Expandir todo»).</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
