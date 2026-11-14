import { useEffect, useMemo, useState } from 'react';
import { IdentityDialog, IdentityRequestsPanel, LevelBadge } from './IdentityAdmin';
import { ExceptionalRequestsPanel, ExceptionalRolesDialog } from './ExceptionalAuthorization';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { SearchSelect } from '../components/SearchSelect';

type Role = { id:string; code:string; name:string; description:string|null; isActive:boolean; permissions:string[] };
type LegalEntity = { id:string; code:string; name:string; status:string };
type UserType = 'COLABORADOR'|'OPERADOR';
type User = {
  id:string; email:string; fullName:string|null; userType:UserType|null; legacyRole:string; isActive:boolean; employeeId:string|null; personRut?:string|null; lockedUntil?:string|null; mfaEnabledAt?:string|null; identityLevel?:string|null; identityVerifiedBy?:string|null; identityVerifiedVia?:string|null; failedCount?:number|null;
  roles:string[]; legalEntityIds:string[]; createdAt:string; createdBy:string|null; updatedBy:string|null; deactivatedAt:string|null; deactivatedBy:string|null;
};
type AuditEntry = { id:string; action:string; performedBy:string; detail:Record<string, unknown>|null; createdAt:string };
type Draft = { id?:string; fullName:string; email:string; password:string; isActive:boolean; userType:UserType; legalEntityIds:string[]; roles:string[]; employeeId:string; personRut:string; lockedRut?:boolean };
type LinkableEmployee = { id:string; rut:string|null; name:string; email:string|null; linkedUserId:string|null; linkedUserEmail:string|null; legalEntityIds:string[] };

const TYPE_LABEL: Record<UserType,string> = { COLABORADOR:'Colaborador', OPERADOR:'Operador' };
const ACTION_LABEL: Record<string,string> = {
  USUARIO_CREADO:'Creación', USUARIO_MODIFICADO:'Modificación', USUARIO_ACTIVADO:'Activación', USUARIO_DESACTIVADO:'Desactivación',
  ROLES_ASIGNADOS:'Asignación de roles', CONTRASENA_RESTABLECIDA:'Contraseña restablecida',
};
const EMPTY: Draft = { fullName:'', email:'', password:'', isActive:true, userType:'OPERADOR', legalEntityIds:[], roles:[], employeeId:'', personRut:'' };

/** Misma política que el servidor (el servidor es quien decide; esto solo orienta al usuario). */
function passwordIssues(password:string, email:string): string[] {
  const issues:string[] = [];
  if (password.length < 12) issues.push('al menos 12 caracteres');
  if (new TextEncoder().encode(password).length > 72) issues.push('máximo 72 bytes');
  if (!/[a-z]/.test(password)) issues.push('una minúscula');
  if (!/[A-Z]/.test(password)) issues.push('una mayúscula');
  if (!/[0-9]/.test(password)) issues.push('un número');
  if (!/[^A-Za-z0-9]/.test(password)) issues.push('un símbolo');
  if (/\s/.test(password)) issues.push('sin espacios');
  if (/(.)\1\1\1/.test(password)) issues.push('sin 4 caracteres repetidos seguidos');
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 3 && password.toLowerCase().includes(local)) issues.push('no contener el identificador');
  if (/(password|contrase(n|ñ)a|123456|qwerty|admin|gpr|clave|welcome|bienvenido)/i.test(password)) issues.push('sin palabras de uso común');
  return issues;
}

function generatePassword(): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!#$%&*+-=?@_'];
  const all = sets.join('');
  const random = (n:number) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  for (;;) {
    const chars = sets.map((s) => s[random(s.length)]);
    while (chars.length < 16) chars.push(all[random(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) { const j = random(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    const candidate = chars.join('');
    if (!passwordIssues(candidate, '').length) return candidate;
  }
}

function fmt(date:string|null) { return date ? new Date(date).toLocaleString('es-CL') : '—'; }

export function SecurityUsersAdmin() {
  const { user: me } = useAuth();
  const canManage = me?.role === 'ADMIN' || (me?.permissions ?? []).includes('security.manage');
  const [roles,setRoles]=useState<Role[]>([]);
  const [entities,setEntities]=useState<LegalEntity[]>([]);
  const [users,setUsers]=useState<User[]>([]);
  const [employees,setEmployees]=useState<LinkableEmployee[]>([]);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [showPassword,setShowPassword]=useState(false);
  const [statusFor,setStatusFor]=useState<{ user:User; reason:string }|null>(null);
  const [auditFor,setAuditFor]=useState<{ user:User; entries:AuditEntry[] }|null>(null);
  const [filter,setFilter]=useState('');
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [saving,setSaving]=useState(false);
  const [identityFor,setIdentityFor]=useState<{ kind:'verify'|'correct'; user:User }|null>(null);
  const [exceptionalFor,setExceptionalFor]=useState<User|null>(null);
  const [excKey,setExcKey]=useState(0);

  async function load() {
    try {
      const [r,e,u] = await Promise.all([api.get<Role[]>('/security/roles'), api.get<LegalEntity[]>('/security/legal-entities'), api.get<User[]>('/security/users')]);
      api.get<LinkableEmployee[]>('/security/employees').then(setEmployees).catch(()=>setEmployees([]));
      setRoles(r); setEntities(e); setUsers(u);
    } catch(e) { setError(e instanceof Error?e.message:'Error'); }
  }
  useEffect(()=>{ void load(); },[]);

  const entityName = (id:string) => entities.find((e)=>e.id===id)?.name ?? id;
  const isEdit = Boolean(draft?.id);
  const issues = draft && (draft.password || !isEdit) ? passwordIssues(draft.password, draft.email) : [];
  const effective = useMemo(()=> draft ? [...new Set(roles.filter(r=>draft.roles.includes(r.code)).flatMap(r=>r.permissions))].sort() : [], [draft, roles]);
  const visible = users.filter((u)=> !filter || `${u.fullName ?? ''} ${u.email}`.toLowerCase().includes(filter.toLowerCase()));

  function reset() { setError(''); setMessage(''); }
  /** SEG-CRIT: códigos de recuperación propios (exige el código actual de la aplicación; invalida los anteriores). */
  async function regenerateCodes() {
    const code = window.prompt('Código actual de su aplicación autenticadora (6 dígitos). Los códigos anteriores dejarán de servir:');
    if (!code?.trim()) return;
    reset();
    try {
      const r = await api.post<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { code: code.trim() });
      window.alert('Guarde estos códigos ahora; no se volverán a mostrar:\n\n' + r.recoveryCodes.join('\n'));
      setMessage('Códigos de recuperación regenerados');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudieron regenerar los códigos'); }
  }
  async function accessAction(u: User, op: 'unlock'|'mfa-reset', question: string) {
    const reason = window.prompt(question);
    if (!reason?.trim()) return;
    reset();
    try { await api.post(`/security/users/${u.id}/${op}`, { reason: reason.trim() }); setMessage(op==='unlock' ? 'Cuenta desbloqueada' : 'Segundo factor restablecido: la persona deberá enrolarlo en su próximo ingreso'); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar la operación'); }
  }
  function openNew() { reset(); setAuditFor(null); setStatusFor(null); setShowPassword(false); setDraft({ ...EMPTY, legalEntityIds: entities.length===1 ? [entities[0].id] : [] }); }
  function openEdit(u:User) {
    reset(); setAuditFor(null); setStatusFor(null); setShowPassword(false);
    setDraft({ id:u.id, fullName:u.fullName ?? '', email:u.email, password:'', isActive:u.isActive, userType:u.userType ?? (u.roles.length?'OPERADOR':'COLABORADOR'), legalEntityIds:[...u.legalEntityIds], roles:[...u.roles], employeeId:u.employeeId ?? '', personRut:u.personRut ?? '', lockedRut:!!u.personRut });
  }
  function toggle(list:'roles'|'legalEntityIds', value:string) {
    setDraft((d)=> d && { ...d, [list]: d[list].includes(value) ? d[list].filter((x)=>x!==value) : [...d[list], value] });
  }

  async function save() {
    if (!draft) return;
    reset(); setSaving(true);
    try {
      if (isEdit) {
        await api.patch(`/security/users/${draft.id}`, { fullName:draft.fullName, userType:draft.userType, legalEntityIds:draft.legalEntityIds, roles:draft.roles, employeeId:draft.employeeId || null, ...(!draft.lockedRut && draft.personRut.trim() ? { personRut:draft.personRut.trim() } : {}), ...(draft.password ? { newPassword:draft.password } : {}) });
        setMessage('Usuario actualizado. Los cambios quedaron registrados en la auditoría.');
      } else {
        await api.post('/security/users', { fullName:draft.fullName, email:draft.email, password:draft.password, isActive:draft.isActive, userType:draft.userType, legalEntityIds:draft.legalEntityIds, roles:draft.roles, ...(draft.employeeId ? { employeeId:draft.employeeId } : {}), ...(draft.personRut.trim() ? { personRut:draft.personRut.trim() } : {}) });
        setMessage(`Usuario ${draft.email.trim().toLowerCase()} creado. Entregue la contraseña inicial por un canal seguro.`);
      }
      setDraft(null); await load();
    } catch(e) { setError(e instanceof Error?e.message:'Error al guardar'); }
    finally { setSaving(false); }
  }

  async function changeStatus() {
    if (!statusFor) return;
    reset(); setSaving(true);
    try {
      await api.put(`/security/users/${statusFor.user.id}/status`, { isActive: !statusFor.user.isActive, reason: statusFor.reason });
      setMessage(statusFor.user.isActive ? 'Usuario desactivado. Su historial se conserva.' : 'Usuario reactivado.');
      setStatusFor(null); await load();
    } catch(e) { setError(e instanceof Error?e.message:'Error'); }
    finally { setSaving(false); }
  }

  async function openAudit(u:User) {
    reset(); setDraft(null); setStatusFor(null);
    try { setAuditFor({ user:u, entries: await api.get<AuditEntry[]>(`/security/users/${u.id}/audit`) }); }
    catch(e) { setError(e instanceof Error?e.message:'Error'); }
  }

  const canSave = draft && draft.fullName.trim().length>=3 && (isEdit || /.+@.+\..+/.test(draft.email.trim())) && draft.legalEntityIds.length>0 && !issues.length && (isEdit || draft.password) && (draft.userType!=='OPERADOR' || draft.lockedRut || !!draft.personRut.trim() || !!draft.employeeId);

  return <div>
    <h1>Definición y control de usuarios</h1>
    <p className="subtitle">Crea usuarios, los clasifica como colaboradores u operadores, acota sus empresas y asigna uno o varios roles de acceso. Los usuarios no se eliminan: se desactivan y su historial se conserva.</p>
    {error&&<div className="error">{error}</div>}{message&&<div className="success">{message}</div>}
    {(()=>{ const gaps=users.filter(u=>u.isActive && u.identityLevel!=='VERIFICADO' && (u.roles.length>0 || u.legacyRole==='ADMIN' || u.legacyRole==='RRHH')); return gaps.length ? <div className="error">IDN-01 · {gaps.length} cuenta(s) con privilegios administrativos sin identidad VERIFICADA: {gaps.map(u=>`${u.email} (${u.personRut ? (u.identityLevel ?? 'VALIDADO') : 'sin RUN'})`).join(', ')}. Sin verificación no administran Seguridad ni reciben roles de Seguridad; el dígito verificador no acredita identidad. La verifica otro administrador con «Verificar identidad».</div> : null; })()}

    <IdentityRequestsPanel canManage={!!canManage} onChanged={()=>void load()} />
    <ExceptionalRequestsPanel canManage={!!canManage} refreshKey={excKey} onChanged={()=>void load()} />
    {exceptionalFor && <ExceptionalRolesDialog user={exceptionalFor} roles={roles} onClose={()=>setExceptionalFor(null)} onDone={(m)=>{ setExceptionalFor(null); setMessage(m); setExcKey((k)=>k+1); }} />}
    {identityFor && <IdentityDialog mode={identityFor} onClose={()=>setIdentityFor(null)} onDone={async(m)=>{ setIdentityFor(null); setMessage(m); await load(); }} />}

    <div className="row-actions" style={{ margin:'0.75rem 0' }}>
      {canManage && <button type="button" onClick={openNew}>Nuevo usuario</button>}
      <button type="button" className="secondary" onClick={regenerateCodes}>Regenerar mis códigos de recuperación</button>
      <input placeholder="Buscar por nombre o identificador" value={filter} onChange={(e)=>setFilter(e.target.value)} style={{ minWidth:260 }} />
    </div>

    <div className="card"><table><thead><tr><th>Nombre</th><th>Identificador de acceso</th><th>RUN de la persona</th><th>Clasificación</th><th>Roles de acceso</th><th>Empresas</th><th>Estado</th><th></th></tr></thead><tbody>
      {visible.map(u=><tr key={u.id}>
        <td>{u.fullName ?? <span className="subtitle">Sin nombre registrado</span>}</td>
        <td>{u.email}</td>
        <td>{u.personRut ?? <span className="legacy-debt">Sin identidad</span>} <LevelBadge level={u.personRut ? (u.identityLevel ?? 'VALIDADO') : null} />{u.identityLevel==='VERIFICADO' && <div className="subtitle">por {u.identityVerifiedBy} ({u.identityVerifiedVia === 'INICIAL_EXCEPCIONAL' ? 'procedimiento inicial excepcional' : u.identityVerifiedVia === 'CORRECCION' ? 'corrección aprobada' : 'verificación administrativa'})</div>}</td>
        <td>{u.userType ? TYPE_LABEL[u.userType] : <span className="subtitle">{u.roles.length?'Colaborador + Operador':'Solo colaborador'} (sin clasificar)</span>}</td>
        <td>{u.roles.join(', ')||'—'}</td>
        <td>{u.legalEntityIds.length ? u.legalEntityIds.map(entityName).join(', ') : <span className="subtitle">Sin restricción</span>}</td>
        <td><span className={`badge ${u.isActive?'active':'inactive'}`}>{u.isActive?'Activo':'Inactivo'}</span>
          {u.lockedUntil && new Date(u.lockedUntil) > new Date() && <div><span className="badge inactive">Bloqueada hasta {new Date(u.lockedUntil).toLocaleTimeString('es-CL', { timeZone:'America/Santiago', hour:'2-digit', minute:'2-digit' })}</span></div>}
          <div className="subtitle">2 pasos: {u.mfaEnabledAt ? 'enrolado' : 'pendiente'}</div></td>
        <td><div className="row-actions">
          {canManage && <button type="button" onClick={()=>openEdit(u)}>Modificar</button>}
          {canManage && u.id!==me?.id && <button type="button" className={u.isActive?'danger-btn':''} onClick={()=>{ reset(); setDraft(null); setAuditFor(null); setStatusFor({ user:u, reason:'' }); }}>{u.isActive?'Desactivar':'Activar'}</button>}
          {canManage && u.id!==me?.id && u.lockedUntil && new Date(u.lockedUntil) > new Date() && <button type="button" className="secondary" onClick={()=>accessAction(u, 'unlock', 'Motivo del desbloqueo:')}>Desbloquear</button>}
          {canManage && u.id!==me?.id && u.mfaEnabledAt && <button type="button" className="secondary" onClick={()=>accessAction(u, 'mfa-reset', 'Motivo y cómo verificó la identidad de la persona (mínimo 10 caracteres). Deberá enrolar nuevamente su aplicación autenticadora:')}>Restablecer 2 pasos</button>}
          {canManage && u.id!==me?.id && u.identityLevel!=='VERIFICADO' && <button type="button" className="secondary" onClick={()=>setIdentityFor({ kind:'verify', user:u })}>Verificar identidad</button>}
          {canManage && u.id!==me?.id && u.personRut && <button type="button" className="secondary" onClick={()=>setIdentityFor({ kind:'correct', user:u })}>Corregir RUN</button>}
          {canManage && u.id!==me?.id && u.isActive && <button type="button" className="secondary" title="Solo si «Modificar» rechaza la asignación por la cadena de verificación" onClick={()=>setExceptionalFor(u)}>Autorización excepcional</button>}
          <button type="button" className="secondary" onClick={()=>openAudit(u)}>Historial</button>
        </div></td>
      </tr>)}
      {!visible.length && <tr><td colSpan={8} className="empty">Sin usuarios</td></tr>}
    </tbody></table></div>

    {statusFor && <div className="card">
      <h2>{statusFor.user.isActive?'Desactivar':'Activar'} {statusFor.user.email}</h2>
      <p className="hint">{statusFor.user.isActive?'El usuario no podrá iniciar sesión. Sus solicitudes, aprobaciones y auditorías se conservan.':'El usuario recupera el acceso con sus roles actuales.'}</p>
      <div className="form-grid"><label style={{ gridColumn:'1 / -1' }}>Motivo (obligatorio)<input value={statusFor.reason} onChange={(e)=>setStatusFor({ ...statusFor, reason:e.target.value })} maxLength={500} /></label></div>
      <div className="row-actions" style={{ marginTop:'0.75rem' }}>
        <button type="button" className={statusFor.user.isActive?'danger-btn':''} disabled={saving || statusFor.reason.trim().length<5} onClick={changeStatus}>{saving?'Guardando...':'Confirmar'}</button>
        <button type="button" className="secondary" onClick={()=>setStatusFor(null)}>Cancelar</button>
      </div>
    </div>}

    {draft && <div className="card">
      <h2>{isEdit ? `Modificar ${draft.email}` : 'Nuevo usuario'}</h2>
      <div className="form-grid">
        <label>Nombre completo<input value={draft.fullName} onChange={(e)=>setDraft({ ...draft, fullName:e.target.value })} maxLength={150} /></label>
        <label>Correo / identificador de acceso<input type="email" value={draft.email} disabled={isEdit} onChange={(e)=>setDraft({ ...draft, email:e.target.value })} maxLength={255} autoComplete="off" />{isEdit && <span className="subtitle">No se modifica: preserva el historial.</span>}</label>
        <label>{isEdit ? 'Restablecer contraseña (opcional)' : 'Contraseña inicial'}
          <span className="row-actions">
            <input type={showPassword?'text':'password'} value={draft.password} onChange={(e)=>setDraft({ ...draft, password:e.target.value })} autoComplete="new-password" style={{ flex:1 }} />
            <button type="button" className="secondary" onClick={()=>setShowPassword(v=>!v)}>{showPassword?'Ocultar':'Ver'}</button>
            <button type="button" className="secondary" onClick={()=>{ setDraft({ ...draft, password:generatePassword() }); setShowPassword(true); }}>Generar segura</button>
          </span>
          {(draft.password || !isEdit) && <span className={issues.length?'error':'subtitle'}>{issues.length ? `Requiere: ${issues.join(', ')}` : 'Contraseña segura'}</span>}
        </label>
        <label>RUN de la persona (identidad)<input value={draft.personRut} disabled={draft.lockedRut} placeholder="12345678-K" maxLength={14} onChange={(e)=>setDraft({ ...draft, personRut:e.target.value })} /><span className="subtitle">{draft.lockedRut ? 'Registrado: la identidad de una cuenta no se modifica.' : 'Obligatorio para operadores. Todas las cuentas de una misma persona comparten su RUN: así se impide que apruebe o modifique lo propio con otra cuenta. Si vincula un colaborador, se toma de su ficha.'}</span></label>
        <label>Clasificación<select value={draft.userType} onChange={(e)=>setDraft({ ...draft, userType:e.target.value as UserType })}><option value="OPERADOR">Operador</option><option value="COLABORADOR">Colaborador</option></select></label>
        <label>Colaborador vinculado (Portal del Colaborador)<SearchSelect value={draft.employeeId} onChange={(e)=>setDraft({ ...draft, employeeId:e.target.value })}><option value="">Sin vincular</option>{employees.filter(x=>!x.linkedUserId || x.linkedUserId===draft.id).map(x=><option key={x.id} value={x.id}>{x.name} · {x.rut ?? 's/RUT'}</option>)}</SearchSelect><span className="subtitle">Necesario para ingresar al portal: la cuenta solo verá los datos de esta persona.</span></label>
        {!isEdit && <label style={{ flexDirection:'row', alignItems:'center' }}><input type="checkbox" checked={draft.isActive} onChange={(e)=>setDraft({ ...draft, isActive:e.target.checked })} /> Usuario activo al crearlo</label>}
      </div>

      <h3>Empresas</h3>
      <p className="hint">El usuario solo opera sobre las empresas seleccionadas (al menos una).</p>
      {entities.map(e=><label key={e.id} style={{ display:'block', margin:'6px 0' }}><input type="checkbox" checked={draft.legalEntityIds.includes(e.id)} onChange={()=>toggle('legalEntityIds', e.id)} /> {e.name} <span className="subtitle">({e.code}{e.status!=='ACTIVE'?` · ${e.status}`:''})</span></label>)}

      <h3>Roles de acceso</h3>
      <p className="hint">Los permisos provienen solo de estos roles. Asigne el mínimo necesario.</p>
      {roles.filter(r=>r.isActive).map(r=><label key={r.id} style={{ display:'block', margin:'6px 0' }}><input type="checkbox" checked={draft.roles.includes(r.code)} onChange={()=>toggle('roles', r.code)} /> <strong>{r.name}</strong> <span className="subtitle">({r.code}){r.description?` — ${r.description}`:''}</span></label>)}
      <h3>Permisos efectivos</h3>
      <p>{effective.join(', ') || 'Sin permisos administrativos'}</p>

      <div className="row-actions">
        <button type="button" onClick={save} disabled={saving || !canSave}>{saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear usuario'}</button>
        <button type="button" className="secondary" onClick={()=>setDraft(null)}>Cancelar</button>
      </div>
    </div>}

    {auditFor && <div className="card">
      <h2>Historial de {auditFor.user.email}</h2>
      <p className="hint">Creado {fmt(auditFor.user.createdAt)}{auditFor.user.createdBy?` por ${auditFor.user.createdBy}`:''}{auditFor.user.deactivatedAt?` · desactivado ${fmt(auditFor.user.deactivatedAt)} por ${auditFor.user.deactivatedBy}`:''}</p>
      <table><thead><tr><th>Fecha</th><th>Acción</th><th>Realizada por</th><th>Detalle</th></tr></thead><tbody>
        {auditFor.entries.map(a=><tr key={a.id}><td>{fmt(a.createdAt)}</td><td>{ACTION_LABEL[a.action] ?? a.action}</td><td>{a.performedBy}</td><td><code style={{ whiteSpace:'pre-wrap' }}>{a.detail ? JSON.stringify(a.detail) : '—'}</code></td></tr>)}
        {!auditFor.entries.length && <tr><td colSpan={4} className="empty">Sin registros de auditoría (cuenta anterior a la administración de usuarios)</td></tr>}
      </tbody></table>
      <button type="button" className="secondary" onClick={()=>setAuditFor(null)}>Cerrar</button>
    </div>}
  </div>;
}
