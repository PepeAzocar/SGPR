import { OrgDeleteDialog, OrgMoveDialog } from '../components/OrgObjectDialogs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { loadCompanyLogo, logoHeaderHtml } from '../lib/companyLogo';
import type { LegalEntity } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { todayCivil } from '../lib/datetime';

/**
 * ORG-02 — Diseñador gráfico de la estructura organizacional. Se construye siempre desde los datos de
 * GPR (/org-units, el mismo modelo del mantenedor): en modo Diseño edita directo o prepara una
 * reorganización en borrador (publicable con fecha futura); en modo Consulta navega la estructura,
 * también a una fecha histórica. Exporta a PNG y a PDF (impresión).
 */
type Unit = { id: string; code: string | null; name: string; level: number; levelName: string; parentId: string | null; status: 'ACTIVE' | 'INACTIVE'; positions: number; occupants: number; issues: string[]; costCenterId: string | null; location: string | null; description: string | null; draft?: 'NEW' | 'CHANGED' };
type Op = { op: 'CREATE'; ref: string; level: number; parentId?: string | null; parentRef?: string | null; code: string; name: string } | { op: 'UPDATE'; unitId: string; data: Record<string, string | null> } | { op: 'MOVE'; unitId: string; parentId?: string | null; parentRef?: string | null } | { op: 'DEACTIVATE'; unitId: string };
type Reorg = { id: string; name: string; status: string; effectiveDate: string | null; changes: Op[]; result: { error?: { message: string } } | null };
type Positioned = { u: Unit; x: number; y: number; hasKids: boolean };
const W = 190, H = 70, HG = 26, VG = 70;
const COLORS: Record<number, string> = { 1: '#1f4e79', 2: '#2e75b6', 3: '#5b9bd5' };
const today = () => todayCivil();
const msgOf = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Aplica los cambios del borrador sobre la estructura (vista previa en el cliente). */
function withDraft(units: Unit[], ops: Op[]): Unit[] {
  const map = new Map(units.map((u) => [u.id, { ...u }]));
  for (const op of ops) {
    if (op.op === 'CREATE') map.set(op.ref, { id: op.ref, code: op.code, name: op.name, level: op.level, levelName: '', parentId: op.parentRef ?? op.parentId ?? null, status: 'ACTIVE', positions: 0, occupants: 0, issues: [], costCenterId: null, location: null, description: null, draft: 'NEW' });
    else if (op.op === 'UPDATE') { const u = map.get(op.unitId); if (u) Object.assign(u, op.data, { draft: u.draft ?? 'CHANGED' }); }
    else if (op.op === 'MOVE') { const u = map.get(op.unitId); const p = map.get(op.parentRef ?? op.parentId ?? ''); if (u) { u.parentId = p?.id ?? null; u.level = p ? p.level + 1 : 1; u.draft = u.draft ?? 'CHANGED'; } }
    else if (op.op === 'DEACTIVATE') { const u = map.get(op.unitId); if (u) { u.status = 'INACTIVE'; u.draft = u.draft ?? 'CHANGED'; } }
  }
  return [...map.values()];
}

export function OrgDesignerPage() {
  const { user } = useAuth();
  const canDesign = user?.role === 'ADMIN' || user?.role === 'RRHH' || (user?.permissions ?? []).includes('people.manage');
  const canPublish = user?.role === 'ADMIN' || (user?.permissions ?? []).includes('org.publish');
  const [entities, setEntities] = useState<LegalEntity[]>([]);
  const [le, setLe] = useState('');
  const [mode, setMode] = useState<'design' | 'consult'>(canDesign ? 'design' : 'consult');
  const [on, setOn] = useState('');
  const [units, setUnits] = useState<Unit[]>([]);
  const [levels, setLevels] = useState<Array<{ level: number; name: string }>>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 20, y: 20 });
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; over: string | null } | null>(null);
  const [panning, setPanning] = useState<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [reorgs, setReorgs] = useState<Reorg[]>([]);
  const [draft, setDraft] = useState<Reorg | null>(null);
  const [ops, setOps] = useState<Op[]>([]);
  const [positions, setPositions] = useState<Array<{ id: string; code: string | null; title: string; occupants: number; status: string }> | null>(null);
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [orgDel, setOrgDel] = useState<string | null>(null);
  const [orgMove, setOrgMove] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => { api.get<LegalEntity[]>('/legal-entities').then((e) => { setEntities(e); if (e.length) setLe(e[0].id); }).catch(() => setEntities([])); }, []);
  const load = () => {
    if (!le) return;
    api.get<Unit[]>(`/org-units?legalEntityId=${le}${on && mode === 'consult' ? `&on=${on}` : ''}`).then(setUnits).catch((e) => setMsg({ ok: false, text: msgOf(e, 'No se pudo cargar la estructura') }));
    api.get<Array<{ level: number; name: string }>>(`/org-levels?legalEntityId=${le}`).then(setLevels).catch(() => setLevels([]));
    api.get<Reorg[]>(`/org-reorganizations?legalEntityId=${le}`).then(setReorgs).catch(() => setReorgs([]));
  };
  useEffect(load, [le, on, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const levelName = (n: number) => levels.find((l) => l.level === n)?.name ?? `Nivel ${n}`;
  const view = useMemo(() => (draft ? withDraft(units, ops) : units), [units, ops, draft]);

  // Disposición en árbol (anchos de subárbol); las ramas contraídas no se dibujan.
  const layout = useMemo(() => {
    const kids = new Map<string | null, Unit[]>();
    const ids = new Set(view.map((u) => u.id));
    for (const u of view) { const k = u.parentId && ids.has(u.parentId) ? u.parentId : null; kids.set(k, [...(kids.get(k) ?? []), u]); }
    for (const list of kids.values()) list.sort((a, b) => (a.code ?? a.name).localeCompare(b.code ?? b.name));
    const out: Positioned[] = [], links: Array<[Positioned, Positioned]> = [];
    let cursor = 0;
    const place = (u: Unit, depth: number): Positioned => {
      const children = collapsed.has(u.id) ? [] : kids.get(u.id) ?? [];
      const placed = children.map((c) => place(c, depth + 1));
      const x = placed.length ? (placed[0].x + placed[placed.length - 1].x) / 2 : (cursor++) * (W + HG);
      const p = { u, x, y: depth * (H + VG), hasKids: (kids.get(u.id) ?? []).length > 0 };
      out.push(p); for (const c of placed) links.push([p, c]);
      return p;
    };
    for (const r of kids.get(null) ?? []) place(r, 0);
    const width = Math.max(1, cursor) * (W + HG), height = (Math.max(0, ...out.map((p) => p.y)) + H + 20);
    return { nodes: out, links, width, height };
  }, [view, collapsed]);
  const match = (u: Unit) => !!q && `${u.code ?? ''} ${u.name}`.toLowerCase().includes(q.toLowerCase());
  const selected = view.find((u) => u.id === sel) ?? null;

  const fit = () => {
    const w = wrapRef.current?.clientWidth ?? 1000, h = wrapRef.current?.clientHeight ?? 600;
    const z = Math.min(1.5, Math.max(0.2, Math.min((w - 40) / layout.width, (h - 40) / layout.height)));
    setZoom(z); setPan({ x: 20, y: 20 });
  };
  const act = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); load(); return true; } catch (e) { setMsg({ ok: false, text: msgOf(e, 'Acción no permitida') }); return false; } };
  const editable = mode === 'design' && canDesign && !on;

  // ── Acciones de diseño (directas o al borrador) ──────────────────────
  const addChild = async (parent: Unit | null) => {
    const level = parent ? parent.level + 1 : 1;
    if (level > 5) { setMsg({ ok: false, text: 'El modelo aprobado tiene cinco niveles (N1 a N5)' }); return; }
    const code = window.prompt(`Código de la nueva unidad (${levelName(level)})`); if (!code) return;
    const name = window.prompt('Denominación'); if (!name) return;
    if (draft) { const ref = `ref_${Date.now()}`; setOps([...ops, { op: 'CREATE', ref, level, ...(parent?.draft === 'NEW' ? { parentRef: parent.id } : { parentId: parent?.id ?? null }), code, name }]); setSel(ref); return; }
    await act(() => api.post('/org-units', { legalEntityId: le, level, parentId: parent?.id, code, name, effectiveFrom: today(), reason: 'Creada en el diseñador' }), 'Unidad creada');
  };
  const move = async (id: string, target: Unit | null) => {
    const u = view.find((x) => x.id === id); if (!u || u.id === target?.id) return;
    let p: Unit | null = target;
    while (p) { if (p.id === id) { setMsg({ ok: false, text: 'Dependencia circular: no puede depender de una unidad subordinada' }); return; } p = view.find((x) => x.id === p!.parentId) ?? null; }
    const newLevel = target ? target.level + 1 : 1;
    if (newLevel > 3) { setMsg({ ok: false, text: 'Fuera del modelo aprobado de tres niveles' }); return; }
    if (newLevel !== u.level && view.some((x) => x.parentId === id && x.status === 'ACTIVE')) { setMsg({ ok: false, text: 'Cambiar de nivel una unidad con dependientes activas alteraría su rama: reubique primero sus dependientes' }); return; }
    if (draft) { setOps([...ops, { op: 'MOVE', unitId: id, ...(target?.draft === 'NEW' ? { parentRef: target.id } : { parentId: target?.id ?? null }) }]); return; }
    const reason = window.prompt(`Motivo de reubicar ${u.code ?? u.name} bajo ${target ? target.code ?? target.name : '(raíz)'}`); if (!reason) return;
    await act(() => api.patch(`/org-units/${id}`, { parentId: target?.id ?? '', level: newLevel, reason }), 'Unidad reubicada (queda en el historial)');
  };
  const deactivate = async (u: Unit) => {
    if (draft) { setOps([...ops, { op: 'DEACTIVATE', unitId: u.id }]); return; }
    const reason = window.prompt(`Motivo de desactivar ${u.code ?? u.name}`); if (!reason) return;
    await act(() => api.post(`/org-units/${u.id}/deactivate`, { reason }), 'Unidad desactivada');
  };
  const saveEdit = async () => {
    if (!selected || !edit) return;
    const data = { code: edit.code, name: edit.name, description: edit.description || null, location: edit.location || null };
    if (draft) { setOps([...ops, { op: 'UPDATE', unitId: selected.id, data }]); setEdit(null); return; }
    if (await act(() => api.patch(`/org-units/${selected.id}`, { ...data, description: edit.description || undefined, location: edit.location || undefined, reason: edit.reason }), 'Unidad modificada')) setEdit(null);
  };
  const openPositions = async (u: Unit) => { if (u.draft === 'NEW') { setPositions([]); return; } try { setPositions((await api.get<{ positions: Array<{ id: string; code: string | null; title: string; occupants: number; status: string }> }>(`/org-units/${u.id}`)).positions); } catch { setPositions([]); } };

  // ── Borradores ───────────────────────────────────────────────────────
  const newDraft = async () => { const name = window.prompt('Nombre de la reorganización'); if (!name) return; try { const r = await api.post<Reorg>('/org-reorganizations', { legalEntityId: le, name, changes: [] }); setDraft(r); setOps([]); load(); } catch (e) { setMsg({ ok: false, text: msgOf(e, 'No se pudo crear el borrador') }); } };
  const saveDraft = () => draft && act(() => api.patch(`/org-reorganizations/${draft.id}`, { changes: ops }), 'Borrador guardado');
  const validateDraft = async () => { if (!draft) return; await api.patch(`/org-reorganizations/${draft.id}`, { changes: ops }); const r = await api.post<{ ok: boolean; errors: Array<{ index: number; message: string }> }>(`/org-reorganizations/${draft.id}/validate`, {}); setMsg(r.ok ? { ok: true, text: 'El borrador es válido' } : { ok: false, text: `Cambio ${r.errors[0].index + 1}: ${r.errors[0].message}` }); };
  const publish = async () => {
    if (!draft) return; const date = window.prompt('Fecha de efecto (AAAA-MM-DD); una fecha futura queda programada', today()); if (!date) return;
    await api.patch(`/org-reorganizations/${draft.id}`, { changes: ops }).catch(() => undefined);
    if (await act(() => api.post(`/org-reorganizations/${draft.id}/publish`, { effectiveDate: date }), date > today() ? `Reorganización programada para el ${date}` : 'Reorganización publicada y aplicada')) { setDraft(null); setOps([]); }
  };

  // ── Exportación ──────────────────────────────────────────────────────
  const svgText = () => { const s = svgRef.current!.cloneNode(true) as SVGSVGElement; s.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); s.setAttribute('width', String(layout.width + 40)); s.setAttribute('height', String(layout.height + 40)); s.querySelector('g')?.setAttribute('transform', 'translate(20,20)'); return new XMLSerializer().serializeToString(s); };
  const exportPng = () => {
    const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = (layout.width + 40) * 2; c.height = (layout.height + 40) * 2; const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.scale(2, 2); g.drawImage(img, 0, 0); const a = document.createElement('a'); a.download = `organigrama_${on || today()}.png`; a.href = c.toDataURL('image/png'); a.click(); };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText())}`;
  };
  // LOGO-01: el organigrama impreso lleva el logotipo corporativo de la empresa seleccionada.
  const exportPdf = async () => { const w = window.open('', '_blank'); if (!w) return; const logo = logoHeaderHtml(await loadCompanyLogo(le), 'Logotipo corporativo'); w.document.write(`<html><head><title>Organigrama ${on || today()}</title><style>@page{size:landscape;margin:10mm}body{margin:0}svg{max-width:100%;height:auto}</style></head><body>${logo}${svgText()}</body></html>`); w.document.close(); w.focus(); w.print(); };

  const nodeAt = (cx: number, cy: number) => layout.nodes.find((p) => cx >= p.x && cx <= p.x + W && cy >= p.y && cy <= p.y + H) ?? null;
  const toChart = (e: { clientX: number; clientY: number }) => { const r = wrapRef.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - pan.x) / zoom, y: (e.clientY - r.top - pan.y) / zoom }; };

  return (
    <div className="page">
      <div className="page-header"><h1>Diseñador Organizacional</h1></div>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="card">
        <div className="form-grid">
          <label>Empresa<select value={le} onChange={(e) => { setLe(e.target.value); setDraft(null); setOps([]); }}>{entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Modo<select value={mode} onChange={(e) => { setMode(e.target.value as 'design' | 'consult'); setOn(''); }}>{canDesign && <option value="design">Diseño</option>}<option value="consult">Consulta</option></select></label>
          {mode === 'consult' && <label>Estructura vigente al<input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>}
          <label>Buscar<input value={q} placeholder="Código o denominación" onChange={(e) => setQ(e.target.value)} /></label>
          <div>
            <button className="btn" onClick={() => setZoom((z) => Math.min(2, z + 0.1))}>＋</button> <button className="btn" onClick={() => setZoom((z) => Math.max(0.2, z - 0.1))}>－</button> <button className="btn" onClick={fit}>Ajustar</button>{' '}
            <button className="btn" onClick={() => setCollapsed(new Set())}>Expandir todo</button> <button className="btn" onClick={() => setCollapsed(new Set(view.filter((u) => u.level === 2).map((u) => u.id)))}>Contraer N2</button>{' '}
            <button className="btn" onClick={exportPng}>PNG</button> <button className="btn" onClick={exportPdf}>PDF</button>
          </div>
        </div>
        {editable && (
          <p>
            {draft ? <>Borrador: <strong>{draft.name}</strong> ({ops.length} cambio(s)) <button className="btn" onClick={saveDraft}>Guardar borrador</button> <button className="btn" onClick={validateDraft}>Validar</button>{' '}
              {canPublish && <button className="btn btn-primary" onClick={publish}>Publicar</button>} <button className="btn" onClick={() => { setDraft(null); setOps([]); }}>Salir del borrador</button></>
              : <>Edición directa · <button className="btn" onClick={newDraft}>Nueva reorganización (borrador)</button>{' '}
                <select value="" onChange={(e) => { const r = reorgs.find((x) => x.id === e.target.value); if (r) { setDraft(r); setOps(r.changes ?? []); } }}><option value="">Abrir borrador…</option>{reorgs.filter((r) => r.status === 'BORRADOR').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>{' '}
                <button className="btn" onClick={() => addChild(null)}>Nueva unidad N1</button></>}
          </p>
        )}
        {reorgs.some((r) => r.status === 'PUBLICADA') && <p><small>Programadas: {reorgs.filter((r) => r.status === 'PUBLICADA').map((r) => `${r.name} (${r.effectiveDate?.slice(0, 10)})${r.result?.error ? ` — rechazada: ${r.result.error.message}` : ''}`).join(' · ')}</small></p>}
        <div ref={wrapRef} style={{ position: 'relative', height: '62vh', overflow: 'hidden', border: '1px solid #ccd', background: '#fafbfd', cursor: panning ? 'grabbing' : drag ? 'copy' : 'grab' }}
          onWheel={(e) => setZoom((z) => Math.min(2, Math.max(0.2, z - e.deltaY * 0.001)))}
          onMouseDown={(e) => { setMenu(null); if (!nodeAt(toChart(e).x, toChart(e).y)) setPanning({ sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y }); }}
          onMouseMove={(e) => { if (panning) setPan({ x: panning.px + e.clientX - panning.sx, y: panning.py + e.clientY - panning.sy }); else if (drag) { const c = toChart(e); setDrag({ ...drag, x: c.x, y: c.y, over: nodeAt(c.x, c.y)?.u.id ?? null }); } }}
          onMouseUp={() => { setPanning(null); if (drag) { const target = drag.over ? view.find((u) => u.id === drag.over) ?? null : null; if (drag.over !== drag.id && target) void move(drag.id, target); setDrag(null); } }}>
          <svg ref={svgRef} width="100%" height="100%" role="img" aria-label="Organigrama">
            <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
              {layout.links.map(([a, b]) => <path key={`${a.u.id}-${b.u.id}`} d={`M${a.x + W / 2},${a.y + H} V${a.y + H + VG / 2} H${b.x + W / 2} V${b.y}`} fill="none" stroke="#8aa" strokeWidth={1.5} />)}
              {layout.nodes.map((p) => {
                const u = p.u, isSel = u.id === sel, over = drag?.over === u.id && drag.id !== u.id;
                return (
                  <g key={u.id} transform={`translate(${p.x},${p.y})`} style={{ cursor: editable ? 'move' : 'pointer' }}
                    onMouseDown={(e) => { e.stopPropagation(); setSel(u.id); setPositions(null); if (editable) { const c = toChart(e); setDrag({ id: u.id, x: c.x, y: c.y, over: null }); } }}
                    onContextMenu={(e) => { e.preventDefault(); setSel(u.id); const r = wrapRef.current!.getBoundingClientRect(); setMenu({ id: u.id, x: e.clientX - r.left, y: e.clientY - r.top }); }}>
                    <rect width={W} height={H} rx={8} fill={u.status === 'INACTIVE' ? '#ddd' : COLORS[u.level] ?? '#7f7f7f'} stroke={over ? '#e8a000' : isSel ? '#111' : match(u) ? '#e8a000' : 'none'} strokeWidth={over || isSel || match(u) ? 3 : 0} strokeDasharray={u.draft ? '6 3' : undefined} />
                    <text x={10} y={18} fontSize={11} fill="#fff" fontWeight={700}>{trunc(u.code ?? '(sin código)', 22)} · N{u.level}</text>
                    <text x={10} y={36} fontSize={12} fill="#fff">{trunc(u.name, 26)}</text>
                    <text x={10} y={56} fontSize={10} fill="#e6eef8">{u.positions} posición(es) · {u.occupants} ocupante(s){u.issues.length ? ' · ⚠' : ''}{u.draft ? ' · borrador' : ''}</text>
                    {p.hasKids && <g onMouseDown={(e) => { e.stopPropagation(); setCollapsed((s) => { const x = new Set(s); if (x.has(u.id)) x.delete(u.id); else x.add(u.id); return x; }); }}>
                      <circle cx={W / 2} cy={H} r={8} fill="#fff" stroke="#678" /><text x={W / 2} y={H + 4} fontSize={12} textAnchor="middle">{collapsed.has(u.id) ? '+' : '−'}</text></g>}
                  </g>
                );
              })}
            </g>
          </svg>
          {menu && (() => { const u = view.find((x) => x.id === menu.id)!; return (
            <div style={{ position: 'absolute', left: menu.x, top: menu.y, background: '#fff', border: '1px solid #aab', boxShadow: '0 2px 8px #0003', zIndex: 5 }} onMouseDown={(e) => e.stopPropagation()}>
              {editable && u.level < 5 && <div className="menu-item" onClick={() => { setMenu(null); void addChild(u); }}>Agregar dependiente ({levelName(u.level + 1)})</div>}
              {editable && <div className="menu-item" onClick={() => { setMenu(null); setEdit({ code: u.code ?? '', name: u.name, description: u.description ?? '', location: u.location ?? '', reason: '' }); }}>Editar atributos</div>}
              {editable && u.status === 'ACTIVE' && <div className="menu-item" onClick={() => { setMenu(null); void deactivate(u); }}>Desactivar</div>}
              {editable && u.level > 1 && <div className="menu-item" onClick={() => { setMenu(null); void move(u.id, null); }}>Convertir en N1 (raíz)</div>}
              {editable && <div className="menu-item" onClick={() => { setMenu(null); setOrgMove(u.id); }}>Trasladar…</div>}
              {editable && <div className="menu-item" onClick={() => { setMenu(null); setOrgDel(u.id); }}>Eliminar…</div>}
              <div className="menu-item" onClick={() => { setMenu(null); void openPositions(u); }}>Ver posiciones</div>
              <div className="menu-item" onClick={() => setMenu(null)}>Cerrar</div>
            </div>); })()}
        </div>
        <p><small>Arrastre una unidad sobre otra para que dependa de ella; clic derecho para el menú; rueda para zoom; arrastre el fondo para desplazar. Colores: {[1, 2, 3].map((n) => `N${n} ${levelName(n)}`).join(' · ')}. Borde discontinuo: cambio en borrador.</small></p>
      </div>
      {selected && (
        <div className="card">
          <h3>{selected.code} · {selected.name} <small>({levelName(selected.level)})</small></h3>
          <p>{selected.positions} posición(es) · {selected.occupants} ocupante(s){selected.issues.length ? ` · ⚠ ${selected.issues.join(' · ')}` : ''}</p>
          {editable && !edit && <><button className="btn" onClick={() => setEdit({ code: selected.code ?? '', name: selected.name, description: selected.description ?? '', location: selected.location ?? '', reason: '' })}>Editar atributos</button>{' '}
            {selected.level < 5 && <button className="btn" onClick={() => addChild(selected)}>Agregar dependiente</button>} <button className="btn" onClick={() => openPositions(selected)}>Ver posiciones</button> <button className="btn" onClick={() => setOrgMove(selected.id)}>Trasladar</button> <button className="btn btn-danger" onClick={() => setOrgDel(selected.id)}>Eliminar</button></>}
          {!editable && <button className="btn" onClick={() => openPositions(selected)}>Ver posiciones</button>}
          {edit && (
            <div className="form-grid">
              <label>Código<input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></label>
              <label>Denominación<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label>Descripción<input value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
              <label>Ubicación<input value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value })} /></label>
              {!draft && <label>Motivo<input value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} /></label>}
              <div><button className="btn btn-primary" onClick={saveEdit}>{draft ? 'Agregar al borrador' : 'Guardar'}</button> <button className="btn" onClick={() => setEdit(null)}>Cancelar</button></div>
            </div>
          )}
          {positions && <table className="table"><thead><tr><th>Código</th><th>Posición</th><th>Ocupantes vigentes</th><th>Estado</th></tr></thead>
            <tbody>{positions.length ? positions.map((p) => <tr key={p.id}><td>{p.code}</td><td>{p.title}</td><td>{p.occupants}</td><td>{p.status}</td></tr>) : <tr><td colSpan={4}>Sin posiciones</td></tr>}</tbody></table>}
        </div>
      )}
      {orgDel && <OrgDeleteDialog kind="unit" id={orgDel} onClose={() => setOrgDel(null)} onDone={(m) => { setOrgDel(null); setSel(null); setMsg({ ok: true, text: m }); load(); }} />}
      {orgMove && <OrgMoveDialog id={orgMove} onClose={() => setOrgMove(null)} onDone={(m) => { setOrgMove(null); setMsg({ ok: true, text: m }); load(); }} />}
    </div>
  );
}
