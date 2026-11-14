import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { SecurityUsersAdmin } from './SecurityUsersAdmin';

type Role = { id:string; code:string; name:string; description:string|null; isActive:boolean; permissions:string[] };
type Permission = { id:string; code:string; name:string; module:string; description:string|null };
type User = { id:string; email:string; legacyRole:string; isActive:boolean; employeeId:string|null; roles:string[] };

function unique(values:string[]) { return [...new Set(values)].sort(); }

export function SecurityPage({ mode }: { mode:'roles'|'users' }) {
  return mode==='users' ? <SecurityUsersAdmin /> : <><SecurityRolesPage mode={mode} /><RoleIncompatibilityPanel /></>;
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
  function selectRole(r:Role){ setSelectedId(r.id); setSelectedCodes([...r.permissions]); setMessage(''); setError(''); }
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
      <div className="card"><table><thead><tr><th>Rol</th><th>Código</th><th>Permisos</th><th>Estado</th><th></th></tr></thead><tbody>{roles.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.code}</td><td>{r.permissions.join(', ')||'Sin permisos'}</td><td>{r.isActive?'Activo':'Inactivo'}</td><td><button type="button" disabled={!r.isActive} onClick={()=>selectRole(r)}>Administrar</button></td></tr>)}</tbody></table></div>
      {selectedRole&&<div className="card"><h2>{selectedRole.name}</h2><p>{selectedRole.description}</p>{['PEOPLE','PAYROLL','UTILITIES','SECURITY','MASTERDATA'].map(module=>{const items=permissions.filter(p=>p.module===module); if(!items.length)return null; return <div key={module}><h3>{module==='MASTERDATA'?'MASTERDATA — Mantenedores y parámetros (por área y operación)':module}</h3>{items.map(p=><label key={p.id} style={{display:'block',margin:'8px 0'}}><input type="checkbox" checked={selectedCodes.includes(p.code)} onChange={()=>toggle(p.code)}/> <strong>{p.name}</strong> <span className="subtitle">— {p.code}</span></label>)}</div>})}<button type="button" onClick={save} disabled={saving}>{saving?'Guardando...':'Guardar permisos'}</button></div>}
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
