import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { SecurityUsersAdmin } from './SecurityUsersAdmin';

type Role = { id:string; code:string; name:string; description:string|null; isActive:boolean; permissions:string[] };
type Permission = { id:string; code:string; name:string; module:string; description:string|null };
type User = { id:string; email:string; legacyRole:string; isActive:boolean; employeeId:string|null; roles:string[] };

function unique(values:string[]) { return [...new Set(values)].sort(); }

export function SecurityPage({ mode }: { mode:'roles'|'users' }) {
  return mode==='users' ? <SecurityUsersAdmin /> : <SecurityRolesPage mode={mode} />;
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
      {selectedRole&&<div className="card"><h2>{selectedRole.name}</h2><p>{selectedRole.description}</p>{['PEOPLE','PAYROLL','UTILITIES','SECURITY'].map(module=>{const items=permissions.filter(p=>p.module===module); if(!items.length)return null; return <div key={module}><h3>{module}</h3>{items.map(p=><label key={p.id} style={{display:'block',margin:'8px 0'}}><input type="checkbox" checked={selectedCodes.includes(p.code)} onChange={()=>toggle(p.code)}/> <strong>{p.name}</strong> <span className="subtitle">— {p.code}</span></label>)}</div>})}<button type="button" onClick={save} disabled={saving}>{saving?'Guardando...':'Guardar permisos'}</button></div>}
    </>}
  </div>;
}
