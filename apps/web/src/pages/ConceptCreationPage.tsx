import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { LaborRegime, PayrollConcept } from '../api/types';

const symbolicAccounts = [
  { code: 'REM_HAB', description: 'Haberes de remuneraciones' },
  { code: 'REM_DESC', description: 'Descuentos de remuneraciones' },
  { code: 'REM_PROV', description: 'Provisiones de remuneraciones' },
  { code: 'REM_TRANS', description: 'Cuenta transitoria de remuneraciones' },
];
const initial = {
  code:'', name:'', description:'', type:'EARNING', category:'TAXABLE', categoryUi:'TAXABLE_TAXED',
  inputMode:'AMOUNT', calculationMode:'MANUAL', allowsManualInput:true, allowsInstallments:false,
  requiresValidity:true, pensionTaxable:true, healthTaxable:true, afcTaxable:true, incomeTaxable:true,
  debitAccount:'', creditAccount:'', clearingAccount:'', requiresCostCenter:false,
  budgetControlled:false, effectiveFrom:'', effectiveTo:'9999-12-31', laborRegimeIds:[] as string[], isActive:true
};
const dateValue=(v?:string|null)=>v ? v.slice(0,10) : '';
const inputLabel:Record<string,string>={NONE:'Ninguno',AMOUNT:'Ingr. por Monto',LOGICAL:'Ingr. Lógico',DATE:'Ingr. por Fecha',QUANTITY:'Ingr. por Cantidad',HOURS_MINUTES:'Horas/Minutos',EXTERNAL:'Ingr. Mant/Externo'};

export function ConceptCreationPage() {
  const [form,setForm]=useState(initial);
  const [concepts,setConcepts]=useState<PayrollConcept[]>([]);
  const [regimes,setRegimes]=useState<LaborRegime[]>([]);
  const [editing,setEditing]=useState<PayrollConcept|null>(null);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [statusFilter,setStatusFilter]=useState('ALL');
  const [categoryFilter,setCategoryFilter]=useState('ALL');
  const [inputFilter,setInputFilter]=useState('ALL');
  const [regimeFilter,setRegimeFilter]=useState('ALL');
  // ACUM-01: acumuladores (legales, comunes y locales) que incluyen cada haber y los que pueden leer sus fórmulas.
  const [accDeps,setAccDeps]=useState<Array<{code:string;kind:string;stage:string|null;legalEntityId:string|null;feeds:string[];readers:Array<{concept:string}>}>>([]);
  useEffect(()=>{api.get<typeof accDeps>('/accumulators/dependencies').then(setAccDeps).catch(()=>undefined);},[]);
  const load=()=>Promise.all([
    api.get<PayrollConcept[]>('/payroll-concepts').then(setConcepts),
    api.get<LaborRegime[]>('/labor-regimes').then(setRegimes)
  ]).catch(e=>setError(e instanceof ApiError?e.message:'Error al cargar'));
  useEffect(()=>{load();},[]);

  function setCategory(value:string){
    const taxable=value.startsWith('TAXABLE_'); const taxed=value.endsWith('_TAXED');
    setForm({...form,categoryUi:value,category:taxable?'TAXABLE':'NON_TAXABLE',pensionTaxable:taxable,healthTaxable:taxable,afcTaxable:taxable,incomeTaxable:taxed});
  }
  function categoryUi(c:PayrollConcept){
    const taxable=c.category==='TAXABLE'; const taxed=Boolean(c.incomeTaxable);
    return `${taxable?'TAXABLE':'NON_TAXABLE'}_${taxed?'TAXED':'NOT_TAXED'}`;
  }
  function edit(c:PayrollConcept){
    setEditing(c); setError('');
    setForm({
      ...initial, code:c.code, name:c.name, description:c.description??'', type:'EARNING', category:c.category,
      categoryUi:categoryUi(c), inputMode:c.inputMode??'NONE', calculationMode:c.calculationMode??'FORMULA',
      allowsManualInput:Boolean(c.allowsManualInput), allowsInstallments:Boolean(c.allowsInstallments),
      requiresValidity:Boolean(c.requiresValidity), pensionTaxable:Boolean(c.pensionTaxable), healthTaxable:Boolean(c.healthTaxable),
      afcTaxable:Boolean(c.afcTaxable), incomeTaxable:Boolean(c.incomeTaxable), debitAccount:c.debitAccount??'',
      creditAccount:c.creditAccount??'', clearingAccount:c.clearingAccount??'', requiresCostCenter:Boolean(c.requiresCostCenter),
      budgetControlled:Boolean(c.budgetControlled), effectiveFrom:dateValue(c.effectiveFrom), effectiveTo:dateValue(c.effectiveTo),
      laborRegimeIds:(c.laborRegimes??[]).filter(x=>x.isActive!==false).map(x=>x.laborRegimeId), isActive:c.isActive!==false
    });
    window.scrollTo({top:0,behavior:'smooth'});
  }
  function cancel(){ setEditing(null); setForm(initial); setError(''); }
  async function submit(e:FormEvent){
    e.preventDefault(); setError('');
    try{
      const { categoryUi: _categoryUi, ...payload }=form;
      const body={...payload,type:'EARNING',effectiveFrom:form.effectiveFrom||undefined,effectiveTo:form.effectiveTo||undefined};
      if(editing) await api.patch(`/payroll-concepts/${editing.id}`,body); else await api.post('/payroll-concepts',body);
      cancel(); await load();
    }catch(e){setError(e instanceof ApiError?e.message:'No se pudo guardar');}
  }
  const bool=(k:keyof typeof initial)=>(e:React.ChangeEvent<HTMLInputElement>)=>setForm({...form,[k]:e.target.checked});
  const earnings=useMemo(()=>concepts.filter(c=>c.type==='EARNING'),[concepts]);
  const listed=useMemo(()=>earnings.filter(c=>{
    const q=search.trim().toLowerCase();
    if(q && !`${c.code} ${c.name}`.toLowerCase().includes(q)) return false;
    if(statusFilter==='ACTIVE' && c.isActive===false) return false;
    if(statusFilter==='INACTIVE' && c.isActive!==false) return false;
    if(categoryFilter!=='ALL' && categoryUi(c)!==categoryFilter) return false;
    if(inputFilter!=='ALL' && (c.inputMode??'NONE')!==inputFilter) return false;
    if(regimeFilter!=='ALL' && !(c.laborRegimes??[]).some(r=>r.laborRegimeId===regimeFilter && r.isActive!==false)) return false;
    return true;
  }),[earnings,search,statusFilter,categoryFilter,inputFilter,regimeFilter]);

  return <div>
    <div className="page-header"><div><h2>Definición de Haberes</h2><p className="hint">Maestro técnico de haberes. La definición gobierna cómo podrá imputarse y calcularse cada haber.</p></div></div>
    {error&&<p className="error">{error}</p>}
    <form className="card" onSubmit={submit}>
      <h3>{editing?'Edición técnica del haber':'Definición técnica del haber'}</h3>
      {editing&&<p className="hint">Editando <strong>{editing.code} — {editing.name}</strong>. El código queda protegido para preservar referencias históricas.</p>}
      <div className="form-grid">
        <label>Código<input value={form.code} disabled={Boolean(editing)} onChange={e=>setForm({...form,code:e.target.value.toUpperCase().replace(/\s+/g,'_')})} required /></label>
        <label>Nombre<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required /></label>
        <label>Categoría<select value={form.categoryUi} onChange={e=>setCategory(e.target.value)}><option value="TAXABLE_TAXED">Imponible y Tributable</option><option value="NON_TAXABLE_TAXED">No Imponible y Tributable</option><option value="TAXABLE_NOT_TAXED">Imponible y No Tributable</option><option value="NON_TAXABLE_NOT_TAXED">No Imponible y No Tributable</option></select></label>
        <label>Forma de ingreso<select value={form.inputMode} onChange={e=>setForm({...form,inputMode:e.target.value})}><option value="AMOUNT">Ingr. por Monto</option><option value="LOGICAL">Ingr. Lógico</option><option value="DATE">Ingr. por Fecha</option><option value="QUANTITY">Ingr. por Cantidad</option><option value="EXTERNAL">Ingr. Mant/Externo</option></select></label>
        <label>Fórmula de cálculo<select value={form.calculationMode==='FORMULA'?'YES':'NO'} onChange={e=>setForm({...form,calculationMode:e.target.value==='YES'?'FORMULA':'MANUAL'})}><option value="NO">No</option><option value="YES">Sí</option></select></label>
      </div>
      <h4>Vigencia de imputación</h4><div className="form-grid"><label>Desde<input type="date" value={form.effectiveFrom} onChange={e=>setForm({...form,effectiveFrom:e.target.value})}/></label><label>Hasta<input type="date" value={form.effectiveTo} onChange={e=>setForm({...form,effectiveTo:e.target.value})}/></label></div>
      <h4>Contabilización</h4><div className="form-grid"><label>Cuenta haber/contrapartida<input value={form.creditAccount} onChange={e=>setForm({...form,creditAccount:e.target.value})}/></label><label>Cuenta simbólica<select value={form.clearingAccount} onChange={e=>setForm({...form,clearingAccount:e.target.value})}><option value="">Seleccionar...</option>{symbolicAccounts.map(a=><option key={a.code} value={a.code}>{a.code} — {a.description}</option>)}</select></label><label>Control presupuestario<select value={form.budgetControlled?'YES':'NO'} disabled><option value="NO">No</option><option value="YES">Sí</option></select><span className="hint">Resultado del flujo de definición y aprobación presupuestaria.</span></label><label style={{gridColumn:'1/-1'}}>Descripción<input value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label></div>
      <h4>Propiedades</h4><div className="check-grid">{[['allowsManualInput','Permite imputación manual'],['allowsInstallments','Permite cuotas'],['requiresValidity','Requiere vigencia'],['requiresCostCenter','Exige centro de costo'],['isActive','Activo']].map(([k,l])=><label key={k}><input type="checkbox" checked={Boolean(form[k as keyof typeof form])} onChange={bool(k as keyof typeof initial)}/>{l}</label>)}</div><p className="hint">Imponibilidad y tributabilidad se determinan automáticamente desde la categoría seleccionada.</p>
      <h4>Regímenes aplicables</h4><div className="check-grid">{regimes.filter(r=>r.isActive).map(r=><label key={r.id}><input type="checkbox" checked={form.laborRegimeIds.includes(r.id)} onChange={e=>setForm({...form,laborRegimeIds:e.target.checked?[...form.laborRegimeIds,r.id]:form.laborRegimeIds.filter(x=>x!==r.id)})}/>{r.name}</label>)}</div>
      <div style={{display:'flex',gap:8,marginTop:16}}><button type="submit">{editing?'Guardar cambios':'Guardar haber'}</button>{editing&&<button type="button" className="secondary" onClick={cancel}>Cancelar edición</button>}</div>
      {editing&&(()=>{
        const legal=accDeps.find(a=>a.kind==='LEGAL'&&a.feeds.includes(editing.code));
        const inAcc=accDeps.filter(a=>a.kind!=='LEGAL'&&a.feeds.includes(editing.code));
        const readable=accDeps.filter(a=>a.kind!=='SISTEMA'&&a.stage!=='FINAL');
        return <div className="card" style={{marginTop:12,background:'#f8fafc'}}>
          <h4 style={{marginTop:0}}>Acumuladores</h4>
          <p className="hint">Clasificación legal primaria: <strong>{legal?legal.code:'— (sin cuadrante: revise la definición)'}</strong>. La define la categoría de este haber; incluirlo en otros acumuladores no la cambia.</p>
          <p className="hint">Acumuladores que lo incluyen: {inAcc.map(a=>`${a.code}${a.kind==='LOCAL'?' (local)':''}`).join(', ')||'ninguno'}.</p>
          <p className="hint">Recursos para sus fórmulas (Def. Proc. Cálculo / Maestro de conceptos): {readable.map(a=>`ACUM_${a.code} [${a.stage}]`).join(', ')}. Los locales se leen solo en versiones de su empresa; en la etapa PRE, solo los locales de etapa PRE. Administre su composición en <a href="/accumulators">Nómina → Acumuladores</a>.</p>
        </div>;
      })()}
      {editing&&<p className="hint" style={{marginTop:12}}>Creado: {editing.createdAt?new Date(editing.createdAt).toLocaleString('es-CL'):'Sin dato'}{editing.createdBy?` por ${editing.createdBy}`:''} · Última modificación: {editing.updatedAt?new Date(editing.updatedAt).toLocaleString('es-CL'):'Sin dato'}{editing.updatedBy?` por ${editing.updatedBy}`:''}</p>}
    </form>

    <div className="card"><h3>Listado de Haberes</h3><p className="hint">Consulta y mantenimiento del maestro. Los haberes no se eliminan: se activan o desactivan mediante su definición.</p>
      <div className="form-grid">
        <label>Buscar por código o nombre<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Ej.: 1010 u Horas extras"/></label>
        <label>Estado<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="ALL">Todos</option><option value="ACTIVE">Activos</option><option value="INACTIVE">Inactivos</option></select></label>
        <label>Categoría<select value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)}><option value="ALL">Todas</option><option value="TAXABLE_TAXED">Imponible y Tributable</option><option value="NON_TAXABLE_TAXED">No Imponible y Tributable</option><option value="TAXABLE_NOT_TAXED">Imponible y No Tributable</option><option value="NON_TAXABLE_NOT_TAXED">No Imponible y No Tributable</option></select></label>
        <label>Forma de ingreso<select value={inputFilter} onChange={e=>setInputFilter(e.target.value)}><option value="ALL">Todas</option><option value="NONE">Ninguno</option><option value="AMOUNT">Ingr. por Monto</option><option value="LOGICAL">Ingr. Lógico</option><option value="DATE">Ingr. por Fecha</option><option value="QUANTITY">Ingr. por Cantidad</option><option value="EXTERNAL">Ingr. Mant/Externo</option></select></label>
        <label>Régimen<select value={regimeFilter} onChange={e=>setRegimeFilter(e.target.value)}><option value="ALL">Todos</option>{regimes.filter(r=>r.isActive).map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      </div>
      <p className="hint">{listed.length} haber(es) encontrado(s).</p>
      <div style={{overflowX:'auto'}}><table className="table"><thead><tr><th>Código</th><th>Nombre</th><th>Ingreso</th><th>Fórmula</th><th>Imponible</th><th>Tributable</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>{listed.map(c=><tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{inputLabel[c.inputMode??'NONE']??c.inputMode}</td><td>{c.calculationMode==='FORMULA'?'Sí':'No'}</td><td>{c.pensionTaxable?'Sí':'No'}</td><td>{c.incomeTaxable?'Sí':'No'}</td><td>{c.isActive===false?'Inactivo':'Activo'}</td><td><button type="button" onClick={()=>edit(c)}>Editar</button></td></tr>)}{listed.length===0&&<tr><td colSpan={8}>No hay haberes que coincidan con los filtros.</td></tr>}</tbody></table></div>
    </div>
  </div>;
}
