import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { SecurityUsersAdmin } from './SecurityUsersAdmin';
import { MODULE_LABELS, permissionModules } from './permissionModules';
import { MyIdentityPanel } from './MyIdentityPanel';
import { ExceptionalRequestsPanel, requestRolePermissions } from './ExceptionalAuthorization';

type Role = { id:string; code:string; name:string; description:string|null; isActive:boolean; permissions:string[] };
type Permission = { id:string; code:string; name:string; module:string; description:string|null };
type User = { id:string; email:string; legacyRole:string; isActive:boolean; employeeId:string|null; roles:string[] };

function unique(values:string[]) { return [...new Set(values)].sort(); }

const MD_OPS: Array<[string,string]> = [['view','Consultar'],['create','Crear'],['update','Modificar'],['status','Desactivar / reactivar'],['delete','Eliminar'],['import','Importar'],['export','Exportar']];

/** MASTERDATA: grilla área × operación (cada casilla es un permiso masterdata.<área>.<operación>). */
function MasterDataGrid({ items, selected, toggle }: { items: Permission[]; selected: string[]; toggle: (code:string)=>void }) {
  const areas = unique(items.map(p=>p.code.split('.')[1]).filter(a=>a && a!=='sensitive'));
  const byCode = new Map(items.map(p=>[p.code,p]));
  const setMany = (codes:string[], on:boolean) => codes.forEach(c=>{ if (selected.includes(c)!==on) toggle(c); });
  const sensitive = byCode.get('masterdata.sensitive');
  return <div style={{ overflowX:'auto' }}>
    <table><thead><tr><th>Área</th>{MD_OPS.map(([op,l])=><th key={op} style={{ textAlign:'center' }}>{l}</th>)}<th></th></tr></thead><tbody>
      {areas.map(area=>{ const codes = MD_OPS.map(([op])=>`masterdata.${area}.${op}`).filter(c=>byCode.has(c)); const all = codes.every(c=>selected.includes(c));
        return <tr key={area}><td>{(byCode.get(`masterdata.${area}.view`)?.name ?? area).replace(/^Consultar:\s*/,'')}<div className="subtitle">masterdata.{area}.*</div></td>
          {MD_OPS.map(([op,l])=>{ const c=`masterdata.${area}.${op}`; return <td key={op} style={{ textAlign:'center' }}>{byCode.has(c)&&<input type="checkbox" aria-label={`${l}: ${area}`} title={c} checked={selected.includes(c)} onChange={()=>toggle(c)}/>}</td>; })}
          <td><button type="button" className="secondary" onClick={()=>setMany(codes,!all)}>{all?'Quitar fila':'Toda la fila'}</button></td></tr>; })}
    </tbody></table>
    {sensitive&&<label style={{display:'block',margin:'8px 0'}}><input type="checkbox" checked={selected.includes(sensitive.code)} onChange={()=>toggle(sensitive.code)}/> <strong>{sensitive.name}</strong> <span className="subtitle">— {sensitive.code}: necesario además para crear, modificar o desactivar parámetros sensibles (AFP, salud, tablas legales, empresas)</span></label>}
  </div>;
}

type RoleAuditRow = { id:string; action:string; performedBy:string|null; createdAt:string; detail:any };

/** AUT-01: alta y edición (denominación/descripción) de roles; el rol nace sin permisos. */
function RoleForm({ role, onDone, onCancel }: { role: Role|null; onDone: (msg:string)=>void; onCancel: ()=>void }) {
  const [form,setForm]=useState({ code: role?.code ?? '', name: role?.name ?? '', description: role?.description ?? '' });
  const [error,setError]=useState(''); const [busy,setBusy]=useState(false);
  async function submit(){
    setBusy(true); setError('');
    try {
      if (role) await api.patch(`/security/roles/${role.id}`, { name: form.name, description: form.description });
      else await api.post('/security/roles', form);
      onDone(role ? 'Rol actualizado.' : `Rol ${form.code.toUpperCase()} creado sin permisos. Selecciónelo con «Administrar» para asignarlos.`);
    } catch(e){ setError(e instanceof Error?e.message:'No se pudo guardar'); } finally { setBusy(false); }
  }
  return <div className="card"><h2>{role?`Editar rol ${role.code}`:'Nuevo rol'}</h2>
    {error&&<div className="error">{error}</div>}
    <div className="row-actions" style={{ flexWrap:'wrap' }}>
      <label>Código<br/><input value={form.code} disabled={!!role} onChange={e=>setForm({...form,code:e.target.value.toUpperCase()})} placeholder="MAESTROS_OPERADOR" /></label>
      <label>Denominación<br/><input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Operador de mantenedores" style={{ minWidth:260 }} /></label>
      <label>Descripción<br/><input value={form.description} onChange={e=>setForm({...form,description:e.target.value})} style={{ minWidth:320 }} /></label>
    </div>
    <p className="subtitle">El código es permanente (mayúsculas, números y «_»). Un rol nuevo no tiene permisos ni usuarios: se asignan después.</p>
    <div className="row-actions"><button type="button" disabled={busy||form.name.trim().length<3||(!role&&form.code.trim().length<3)} onClick={submit}>{busy?'Guardando...':role?'Guardar cambios':'Crear rol'}</button><button type="button" className="secondary" onClick={onCancel}>Cancelar</button></div>
  </div>;
}

export function SecurityPage({ mode }: { mode:'roles'|'users' }) {
  return mode==='users' ? <><MyIdentityPanel /><SecurityUsersAdmin /></> : <><MyIdentityPanel /><SecurityRolesPage mode={mode} /><RoleIncompatibilityPanel /></>;
}

function SecurityRolesPage({ mode }: { mode:'roles'|'users' }) {
  const [roles,setRoles]=useState<Role[]>([]);
  const [permissions,setPermissions]=useState<Permission[]>([]);
  const [users,setUsers]=useState<User[]>([]);
  const [selectedId,setSelectedId]=useState<string>('');
  const [selectedCodes,setSelectedCodes]=useState<string[]>([]);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [saving,setSaving]=useState(false);
  const [roleForm,setRoleForm]=useState<Role|null|undefined>(undefined);
  const [roleAudit,setRoleAudit]=useState<RoleAuditRow[]|null>(null);
  const [filter,setFilter]=useState('');
  const [excKey,setExcKey]=useState(0);

  async function load() {
    setError('');
    try {
      const [r,p] = await Promise.all([api.get<Role[]>('/security/roles'), api.get<Permission[]>('/security/permissions')]);
      setRoles(r); setPermissions(p);
      if (mode==='users') setUsers(await api.get<User[]>('/security/users'));
    } catch(e) { setError(e instanceof Error?e.message:'Error'); }
  }
  useEffect(()=>{ void load(); },[mode]);

  const selectedUser=users.find(u=>u.id===selectedId);
  const selectedRole=roles.find(r=>r.id===selectedId);
  const effectivePermissions=useMemo(()=>{
    if(!selectedUser) return [];
    return unique(roles.filter(r=>selectedUser.roles.includes(r.code)).flatMap(r=>r.permissions));
  },[selectedUser,roles]);

  function selectUser(u:User){ setSelectedId(u.id); setSelectedCodes([...u.roles]); setMessage(''); setError(''); }
  function selectRole(r:Role){ setSelectedId(r.id); setSelectedCodes([...r.permissions]); setMessage(''); setError(''); setRoleAudit(null); setRoleForm(undefined); }
  async function openRoleAudit(r:Role){ selectRole(r); try { setRoleAudit(await api.get<RoleAuditRow[]>(`/security/roles/${r.id}/audit`)); } catch(e){ setError(e instanceof Error?e.message:'No se pudo cargar la bitácora'); } }
  const modules = permissionModules(permissions);
  const added = selectedRole ? selectedCodes.filter(c=>!selectedRole.permissions.includes(c)) : [];
  const removed = selectedRole ? selectedRole.permissions.filter(c=>!selectedCodes.includes(c)) : [];
  const shownRoles = roles.filter(r=>!filter.trim() || `${r.name} ${r.code}`.toLowerCase().includes(filter.trim().toLowerCase()));
  function toggle(code:string){ setSelectedCodes(v=>v.includes(code)?v.filter(x=>x!==code):[...v,code]); }

  async function save(){
    if(!selectedId) return;
    setSaving(true); setError(''); setMessage('');
    try {
      if(mode==='users') await api.put(`/security/users/${selectedId}/roles`,{roles:selectedCodes});
      else await api.put(`/security/roles/${selectedId}/permissions`,{permissions:selectedCodes});
      await load(); setMessage('Cambios guardados correctamente.');
    } catch(e){ setError(e instanceof Error?e.message:'Error al guardar'); }
    finally { setSaving(false); }
  }

  return <div>
    <h1>{mode==='roles'?'Roles y perfiles':'Definición y control de usuarios'}</h1>
    <p className="subtitle">{mode==='roles'?'Administra qué permisos entrega cada rol.':'Distingue colaboradores de operadores y asigna uno o varios roles de acceso.'}</p>
    {error&&<div className="error">{error}</div>}{message&&<div className="success">{message}</div>}

    {mode==='users' ? <>
      <div className="card"><table><thead><tr><th>Usuario</th><th>Tipo</th><th>Roles de acceso</th><th>Colaborador</th><th>Estado</th><th></th></tr></thead><tbody>{users.map(u=><tr key={u.id}><td>{u.email}</td><td>{u.roles.length?'Colaborador + Operador':'Solo colaborador'}</td><td>{u.roles.join(', ')||'—'}</td><td>{u.employeeId?'Vinculado':'No vinculado'}</td><td>{u.isActive?'Activo':'Inactivo'}</td><td><button type="button" onClick={()=>selectUser(u)}>Administrar</button></td></tr>)}</tbody></table></div>
      {selectedUser&&<div className="card"><h2>{selectedUser.email}</h2><p><strong>Clasificación:</strong> {selectedCodes.length?'Colaborador + Operador':'Solo colaborador'}</p><p className="subtitle">El acceso al Portal del Colaborador se conserva. Los roles siguientes agregan funciones administrativas.</p>{roles.filter(r=>r.isActive).map(r=><label key={r.id} style={{display:'block',margin:'8px 0'}}><input type="checkbox" checked={selectedCodes.includes(r.code)} onChange={()=>toggle(r.code)}/> <strong>{r.name}</strong> <span className="subtitle">({r.code})</span></label>)}<h3>Permisos efectivos actuales</h3><p>{effectivePermissions.join(', ')||'Sin permisos administrativos'}</p><button type="button" onClick={save} disabled={saving}>{saving?'Guardando...':'Guardar roles'}</button></div>}
    </> : <>
      <ExceptionalRequestsPanel canManage={true} refreshKey={excKey} onChanged={()=>void load()} />
      {roleForm!==undefined ? <RoleForm role={roleForm} onCancel={()=>setRoleForm(undefined)} onDone={async(msg)=>{ setRoleForm(undefined); await load(); setMessage(msg); }} />
        : <div className="row-actions"><button type="button" onClick={()=>{ setSelectedId(''); setRoleForm(null); setMessage(''); setError(''); }}>Nuevo rol</button><input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Buscar rol por nombre o código" aria-label="Buscar rol" style={{ minWidth:260 }} /></div>}
      <div className="card"><table><thead><tr><th>Rol</th><th>Código</th><th>Permisos</th><th>Estado</th><th></th></tr></thead><tbody>{shownRoles.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.code}</td><td>{r.permissions.length ? <><strong>{r.permissions.length}</strong> <span className="subtitle">{r.permissions.slice(0,6).join(', ')}{r.permissions.length>6?'…':''}</span></> : 'Sin permisos'}</td><td>{r.isActive?'Activo':'Inactivo'}</td><td className="row-actions"><button type="button" disabled={!r.isActive} onClick={()=>selectRole(r)}>Administrar</button><button type="button" className="secondary" onClick={()=>{ selectRole(r); setRoleForm(r); }}>Editar</button><button type="button" className="secondary" onClick={()=>openRoleAudit(r)}>Bitácora</button></td></tr>)}</tbody></table></div>
      {selectedRole&&roleAudit&&<div className="card"><h2>Bitácora del rol {selectedRole.code}</h2>{roleAudit.length?<table><thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr></thead><tbody>{roleAudit.map(a=><tr key={a.id}><td>{new Date(a.createdAt).toLocaleString('es-CL')}</td><td>{a.performedBy}</td><td>{a.action}</td><td style={{ fontSize:'0.85em' }}>{a.action==='PERMISOS_DE_ROL_MODIFICADOS' ? <>{(a.detail?.despues??[]).filter((c:string)=>!(a.detail?.antes??[]).includes(c)).map((c:string)=><div key={'+'+c}>+ {c}</div>)}{(a.detail?.antes??[]).filter((c:string)=>!(a.detail?.despues??[]).includes(c)).map((c:string)=><div key={'-'+c}>− {c}</div>)}</> : JSON.stringify(a.detail)}</td></tr>)}</tbody></table>:<p className="subtitle">Sin registros.</p>}<button type="button" className="secondary" onClick={()=>setRoleAudit(null)}>Cerrar</button></div>}
      {selectedRole&&!roleAudit&&roleForm===undefined&&<div className="card"><h2>{selectedRole.name}</h2><p>{selectedRole.description}</p>
        <p className="subtitle">Segregación de funciones: no puede ampliar los permisos de un rol que usted posee (lo hace otro administrador); sí puede retirarlos. Cada cambio queda en la bitácora del rol.</p>
        {modules.map(module=>{const items=permissions.filter(p=>p.module===module); if(!items.length)return null; return <div key={module}><h3>{MODULE_LABELS[module] ?? module} <span className="subtitle">({module} · {items.filter(p=>selectedCodes.includes(p.code)).length}/{items.length})</span></h3>{module==='MASTERDATA' ? <MasterDataGrid items={items} selected={selectedCodes} toggle={toggle} /> : items.map(p=><label key={p.id} style={{display:'block',margin:'8px 0'}}><input type="checkbox" checked={selectedCodes.includes(p.code)} onChange={()=>toggle(p.code)}/> <strong>{p.name}</strong> <span className="subtitle">— {p.code}</span></label>)}</div>})}
        {(added.length>0||removed.length>0)&&<p className="subtitle">Cambios por guardar: {added.length} permiso(s) a otorgar, {removed.length} a revocar.</p>}
        <div className="row-actions"><button type="button" onClick={save} disabled={saving||(!added.length&&!removed.length)}>{saving?'Guardando...':'Guardar permisos'}</button>
        {/cadena|Autorización excepcional/.test(error) && added.length>0 && !removed.length && <button type="button" className="secondary" onClick={async()=>{ try { const m=await requestRolePermissions(selectedRole.id, added); if(m){ setError(''); setMessage(m); setExcKey(k=>k+1); } } catch(e){ setError(e instanceof Error?e.message:'No se pudo solicitar'); } }}>Solicitar autorización excepcional</button>}</div></div>}
    </>}
  </div>;
}


type Rule = { id:string; roleA:string; roleB:string; reason:string; active:boolean; createdBy:string; createdAt:string; updatedBy:string|null };
type Conflict = { person:string; accounts:string[]; pairs:Array<{ roleA:string; roleB:string; reason:string }> };

/** SEG-CIERRE: matriz configurable de roles incompatibles, evaluada por persona (RUN) sobre todas sus cuentas. */
function RoleIncompatibilityPanel() {
  const [rules,setRules]=useState<Rule[]>([]);
  const [conflicts,setConflicts]=useState<Conflict[]>([]);
  const [roles,setRoles]=useState<Role[]>([]);
  const [form,setForm]=useState({ roleA:'', roleB:'', reason:'' });
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  async function load() {
    try {
      const [r,c,ro]=await Promise.all([api.get<Rule[]>('/security/role-incompatibilities'), api.get<Conflict[]>('/security/role-conflicts'), api.get<Role[]>('/security/roles')]);
      setRules(r); setConflicts(c); setRoles(ro.filter(x=>x.isActive));
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo cargar la matriz'); }
  }
  useEffect(()=>{ load(); },[]);
  async function add() {
    setError(''); setMessage('');
    try { await api.post('/security/role-incompatibilities', form); setForm({ roleA:'', roleB:'', reason:'' }); setMessage('Incompatibilidad registrada'); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar'); }
  }
  async function toggle(r: Rule) {
    const reason = window.prompt(`Motivo para ${r.active?'desactivar':'activar'} la incompatibilidad ${r.roleA} + ${r.roleB} (mínimo 10 caracteres):`);
    if (!reason?.trim()) return;
    setError(''); setMessage('');
    try { await api.put(`/security/role-incompatibilities/${r.id}/status`, { active:!r.active, reason }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo actualizar'); }
  }
  return <div className="card">
    <h2>Roles incompatibles (segregación de funciones)</h2>
    <p className="subtitle">Una misma persona —considerando todas sus cuentas por su RUN— no puede reunir dos roles incompatibles. Se valida al crear, modificar, reactivar cuentas y asignar roles.</p>
    {error&&<p className="error">{error}</p>}{message&&<p className="success">{message}</p>}
    <table><thead><tr><th>Rol A</th><th>Rol B</th><th>Fundamento</th><th>Estado</th><th></th></tr></thead><tbody>
      {rules.map(r=><tr key={r.id}><td>{r.roleA}</td><td>{r.roleB}</td><td>{r.reason}</td><td><span className={`badge ${r.active?'active':'inactive'}`}>{r.active?'Activa':'Desactivada'}</span></td><td><button type="button" className="secondary" onClick={()=>toggle(r)}>{r.active?'Desactivar':'Activar'}</button></td></tr>)}
    </tbody></table>
    <div className="row-actions" style={{ flexWrap:'wrap', marginTop:'0.75rem' }}>
      <select value={form.roleA} onChange={(e)=>setForm({ ...form, roleA:e.target.value })} aria-label="Rol A"><option value="">Rol A…</option>{roles.map(r=><option key={r.id} value={r.code}>{r.code}</option>)}</select>
      <select value={form.roleB} onChange={(e)=>setForm({ ...form, roleB:e.target.value })} aria-label="Rol B"><option value="">Rol B…</option>{roles.map(r=><option key={r.id} value={r.code}>{r.code}</option>)}</select>
      <input value={form.reason} onChange={(e)=>setForm({ ...form, reason:e.target.value })} placeholder="Fundamento (mínimo 10 caracteres)" style={{ minWidth:280 }} />
      <button type="button" disabled={!form.roleA || !form.roleB || form.roleA===form.roleB || form.reason.trim().length<10} onClick={add}>Agregar incompatibilidad</button>
    </div>
    <h3>Conflictos vigentes</h3>
    {conflicts.length ? <ul>{conflicts.map(c=><li key={c.person}><strong>{c.person}</strong> ({c.accounts.join(', ')}): {c.pairs.map(p=>`${p.roleA} + ${p.roleB}`).join('; ')}</li>)}</ul> : <p className="subtitle">Ninguna persona incumple la matriz.</p>}
  </div>;
}
