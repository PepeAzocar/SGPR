import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { screenOf, useMasterRegistry, type MdMaintainer, type MdOp } from '../api/masterData';
import { useAuth } from '../auth/AuthContext';

/**
 * MNT-01 — Parámetros del sistema: concentrador de TODOS los mantenedores de datos maestros, organizados por
 * categoría funcional. Cada acceso abre el MISMO mantenedor que ya existe en su menú original (mismas tablas,
 * servicios y reglas); no hay copias. Muestra qué puede hacer el usuario en cada uno según sus permisos.
 */
const OPS: Array<[MdOp, string]> = [['view', 'Consultar'], ['create', 'Crear'], ['update', 'Modificar'], ['delete', 'Eliminar'], ['status', 'Desactivar'], ['import', 'Importar'], ['export', 'Exportar']];
const CLASS_LABEL: Record<MdMaintainer['dataClass'], string> = { CATALOGO: 'Catálogo administrable', LEGAL: 'Tabla legal oficial', CONFIGURACION: 'Configuración del sistema' };
/**
 * UBF-01: accesos con otro nombre a un mantenedor ya registrado (misma pantalla, permisos y capacidades).
 * «Ubicaciones Físicas» es el catálogo WORKPLACE que usa el campo «Ubicación física» de Posiciones.
 */
const ALIASES: Array<{ of: string; label: string }> = [{ of: 'pos.WORKPLACE', label: 'Ubicaciones Físicas' }];
/**
 * POS-SUP: «Posiciones superiores» abre el mantenedor de Posiciones existente (la dependencia jerárquica es el campo
 * «Posición superior» de cada posición: sin tabla ni catálogo propio). Sus capacidades son las del mantenedor de
 * Posiciones: consulta ADMIN y RRHH; creación, modificación y desactivación solo ADMIN (mismas reglas que la API).
 */
type Row = MdMaintainer & { typeLabel?: string };
const positionsRow = (role: string | undefined, categoryLabel: string): Row => {
  const view = role === 'ADMIN' || role === 'RRHH', write = role === 'ADMIN';
  const all = (v: boolean, w: boolean) => ({ view: v, create: w, update: w, delete: w, status: w, import: false, export: false });
  return { key: 'positions.superior', label: 'Posiciones superiores', category: 'positions', categoryLabel, dataClass: 'CATALOGO', typeLabel: 'Estructura (mantenedor de Posiciones)', resource: 'positions',
    sensitive: false, deleteMode: 'org', deleteDeactivates: false, importable: false, route: '/positions', can: all(view, write),
    permisos: { view: 'Rol ADMIN o RRHH', create: 'Rol ADMIN', update: 'Rol ADMIN', delete: 'Rol ADMIN', status: 'Rol ADMIN', import: 'No aplica', export: 'No aplica' } };
};
const withAliases = (list: MdMaintainer[]) => list.flatMap((m) => [m, ...ALIASES.filter((a) => a.of === m.key).map((a) => ({ ...m, label: a.label }))]);

export function SystemParametersPage() {
  const reg = useMasterRegistry();
  const { user } = useAuth();
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const all = useMemo(() => {
    const base: Row[] = withAliases(reg?.maintainers ?? []);
    const cat = reg?.categories.find((c) => c.key === 'positions');
    if (cat) base.push(positionsRow(user?.role, cat.label));
    return base;
  }, [reg, user?.role]);
  const list = useMemo(() => all.filter((m) => (!category || m.category === category) && (!search.trim() || `${m.label} ${m.categoryLabel}`.toLowerCase().includes(search.trim().toLowerCase()))), [all, category, search]);
  if (!reg) return <div className="page"><p>Cargando mantenedores…</p></div>;
  const cats = reg.categories.filter((c) => reg.maintainers.some((m) => m.category === c.key));
  return (
    <div className="page">
      <div className="page-header"><h1>Mantenedores y parámetros del sistema</h1></div>
      <p className="hint">
        Datos maestros y parámetros de GPR, agrupados por área. Cada opción abre el mantenedor oficial (el mismo que en su menú de origen).
        Las operaciones disponibles dependen de sus roles y perfiles; importar y exportar a Excel/CSV requieren permisos explícitos, que se asignan en
        Seguridad → Define Roles y perfiles (módulo MASTERDATA).
      </p>
      <div className="row-actions">
        <label>Área <select value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Todas</option>{cats.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
        <label>Buscar <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Mantenedor…" /></label>
      </div>
      {cats.filter((c) => !category || c.key === category).map((c) => {
        const rows = list.filter((m) => m.category === c.key);
        if (!rows.length) return null;
        return (
          <section key={c.key} className="card" style={{ marginBottom: 12 }}>
            <h2 style={{ marginTop: 0 }}>{c.label}</h2>
            <p className="hint" style={{ marginTop: 0 }}>{c.description}</p>
            <table className="table">
              <thead><tr><th>Mantenedor</th><th>Tipo</th>{OPS.map(([, l]) => <th key={l} style={{ textAlign: 'center' }}>{l}</th>)}<th /></tr></thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={`${m.key}|${m.label}`}>
                    <td>{m.label}{m.sensitive && <span className="badge" title="Parámetro sensible: por la vía granular exige además masterdata.sensitive" style={{ marginLeft: 6 }}>sensible</span>}</td>
                    <td><small>{m.typeLabel ?? CLASS_LABEL[m.dataClass]}</small></td>
                    {OPS.map(([op]) => (
                      <td key={op} style={{ textAlign: 'center' }} title={`${m.permisos[op]}${op === 'import' && !m.importable ? ' (no aplica)' : ''}`}>
                        {op === 'import' && !m.importable ? '—' : m.can[op] ? '✔' : '·'}
                      </td>
                    ))}
                    <td><Link to={screenOf(m)}>Abrir</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <p className="hint">✔ autorizado · · sin autorización · — no aplica. Unidades organizacionales: Diseñador Organizacional, Mantenedor de Unidades e Importar / Exportar estructura.</p>
    </div>
  );
}
