import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { CostCenter, Department, Employee, LaborRegime, LegalEntity, StaffCategory } from '../api/types';
import type { FunctionCatalog } from '../components/FunctionCatalogTab';
import { ConceptSimulationPanel } from '../components/ConceptSimulationPanel';
import { ConceptAccountingSection } from '../components/ConceptAccountingSection';

interface Concept {
  id: string; code: string; name: string; type: 'EARNING' | 'DEDUCTION'; category: string; isSystem: boolean; isActive: boolean; description: string | null;
  calculationMode: string; pensionTaxable: boolean; healthTaxable: boolean; afcTaxable: boolean; incomeTaxable: boolean;
  periodicity: string | null; benefitOrigin: string | null; legalInstrument: string | null; responsible: string | null; projectedAmount: string | null;
  budgetAmount: string | null; fundingSource: string | null; budgetCostCenterId: string | null; isEmployerContribution: boolean; dataClassCode: string | null;
  effectiveFrom: string | null; effectiveTo: string | null; laborRegimes: Array<{ laborRegimeId: string }>;
  /** CT-HAB-01: formato de cálculo, modelo de la biblioteca y origen de una duplicación. */
  calcFormat?: string | null; calcFamily?: string | null; isLibraryModel?: boolean; requiresDocument?: boolean; duplicatedFromId?: string | null; duplicatedFromVersion?: number | null; lreProposedCode?: number | null; weeklyRestBase?: boolean;
}
interface Condition { code: string; label: string; expression: string }
interface Coverage { legalEntityIds?: string[]; laborRegimeIds?: string[]; staffCategoryIds?: string[]; departmentIds?: string[]; positionIds?: string[]; costCenterIds?: string[]; employeeIds?: string[]; excludedEmployeeIds?: string[]; exclusionReason?: string }
interface Adjustment { mode: 'FIXED' | 'PERCENT_SUELDO' | 'UF' | 'UTM' | 'IMM'; amount: number; periodicity?: string; applicationDate?: string; rule?: string }
export interface FormulaVersion {
  id: string; conceptId: string; version: number; formulaExpression: string; condition: string | null; status: string; effectiveFrom: string; effectiveTo: string | null;
  laborRegimeId: string | null; legalEntityId?: string | null; priority: number; conditions: Condition[] | null; coverage: Coverage | null; adjustment: Adjustment | null; rounding: string; dependsOn: string[];
  proportional: boolean; notes: string | null; approvedBy: string | null; approvedAt: string | null; createdBy: string | null;
  /** Motor parametrizable: grupo objetivo, comportamiento frente al Splitter y etapa. */
  targetGroupId: string | null; segmentation: string | null; stage: string;
  /** SEQ-001: paso configurable del plan de secuencia (nulo: paso base de la etapa). */
  sequenceStepCode?: string | null;
}
interface TargetGroupRef { id: string; code: string; name: string; isActive: boolean; versions: Array<{ status: string; version: number }> }
interface AccumulatorRef { id: string; code: string; name: string; kind: string }
interface AccDependency { code: string; feeds: string[]; readers: Array<{ concept: string; version: number; stage: string }> }
type Var = { code: string; description: string };
interface Position { id: string; title: string }
interface Catalogs {
  entities: LegalEntity[]; regimes: LaborRegime[]; categories: StaffCategory[]; departments: Department[]; positions: Position[]; costCenters: CostCenter[]; employees: Employee[];
  functions: FunctionCatalog | null; engineVariables: Array<{ code: string; description: string }>; parameters: string[]; legalConcepts: string[]; classes: Array<{ code: string; name: string }>;
  legalVars: Var[]; conceptVars: Var[]; accumulatorVars: Array<Var & { availableInPost: boolean; availableInPre?: boolean; kind?: string; legalEntityId?: string | null; legalEntityName?: string | null }>; occurrenceVars: Var[]; segmentations: Var[];
  groups: TargetGroupRef[]; accumulators: AccumulatorRef[];
}
/** Naturaleza imponible y tributable (marcas independientes). */
const TAX_CLASSES: Record<string, { label: string; pension: boolean; income: boolean }> = {
  IMP_TRIB: { label: 'Imponible y tributable', pension: true, income: true },
  IMP_NO_TRIB: { label: 'Imponible, no tributable', pension: true, income: false },
  NO_IMP_TRIB: { label: 'No imponible, tributable', pension: false, income: true },
  NO_IMP: { label: 'No imponible ni tributable', pension: false, income: false },
};
const taxClassOf = (c: { pensionTaxable: boolean; incomeTaxable: boolean }) => (c.pensionTaxable ? (c.incomeTaxable ? 'IMP_TRIB' : 'IMP_NO_TRIB') : c.incomeTaxable ? 'NO_IMP_TRIB' : 'NO_IMP');

const ORIGIN: Record<string, string> = { LEGAL: 'Legal', CONTRACTUAL: 'Contractual', CONVENIO_COLECTIVO: 'Convenio colectivo', POLITICA_INSTITUCIONAL: 'Política institucional' };
/** CT-HAB-01: biblioteca de formatos de cálculo de haberes (Código del Trabajo). */
const FORMATS: Record<string, string> = {
  F01: 'Monto fijo mensual', F02: 'Monto fijo por evento', F03: 'Monto fijo condicionado', F04: 'Cantidad × tarifa', F05: 'Base × porcentaje',
  F06: 'Monto comercial × comisión', F07: 'Escala de tramos', F08: 'Días × valor diario', F09: 'Reembolso documentado con tope', F10: 'Diferencia (correcto − pagado)',
};
/** CT-02: instrucciones breves para parametrizar cada formato sin programar (se muestran en la ficha del concepto). */
const FORMAT_GUIDE: Record<string, { use: string; steps: string[]; example: string }> = {
  F01: { use: 'Mismo monto cada mes.', steps: ['Versión → «Monto base»: modo Monto fijo y el valor.', 'Marque «Proporcional» si se reduce con los días de contrato.'], example: '$50.000; ingreso el 11 → $33.333.' },
  F02: { use: 'Un pago fijo por cada hecho (novedad aprobada).', steps: ['Versión → segmentación «Por ocurrencia» y monto base fijo.', 'Cada novedad «Sí» en Ingreso de Haberes paga una vez.'], example: '2 eventos × $60.000 = $120.000.' },
  F03: { use: 'Paga completo solo si se cumple la condición.', steps: ['Versión → «Condiciones»: p. ej. DIAS_AUSENCIA(PERIODO) = 0.', 'Sin declaración de asistencia el cálculo se bloquea (no se supone 0).'], example: '$30.000 o $0.' },
  F04: { use: 'Unidades informadas × tarifa.', steps: ['Fórmula CANTIDAD * MONTO_BASE, por ocurrencia; MONTO_BASE = tarifa.', 'Si es trato diario, marque «Integra la semana corrida».'], example: '40 × $1.500 = $60.000.' },
  F05: { use: 'Porcentaje de una base.', steps: ['Monto base en modo «% del sueldo base» (MONTO_BASE), o una fórmula sobre otra base (p. ej. SUELDO_BASE * 10 / 100).', 'Marque «Proporcional» si corresponde.'], example: '10 % de $900.000 = $90.000.' },
  F06: { use: '% sobre ventas o cobranza informadas.', steps: ['Cree SU parámetro (Def. Proc. Cálculo → Parámetros) con vigencia.', 'Fórmula MONTO_IMPUTADO * SU_PARAMETRO / 100, por ocurrencia.', 'Comisiones diarias: marque «Integra la semana corrida».'], example: '$2.000.000 × 3 % = $60.000.' },
  F07: { use: 'El monto depende del tramo.', steps: ['Cree SU tabla de tramos contiguos (Def. Proc. Cálculo → Tablas).', 'Fórmula LOOKUP(SU_TABLA, CANTIDAD).'], example: '160 unidades → $60.000.' },
  F08: { use: 'Días reconocidos × valor diario.', steps: ['Fórmula MIN(CANTIDAD, DIAS_MES) * MONTO_BASE, por ocurrencia.', 'Si se devenga por día trabajado, marque «Integra la semana corrida».'], example: '12 días × $8.000 = $96.000.' },
  F09: { use: 'Devolución de gastos con tope (no remuneración).', steps: ['Clasificación: no imponible ni tributable (art. 41 inc. 2).', 'Fórmula MIN(MONTO_IMPUTADO, MONTO_BASE) con monto base en UF; exige documento.'], example: 'Gasto $200.000, tope 3 UF → el menor.' },
  F10: { use: 'Diferencia de lo que faltó pagar, nunca negativa.', steps: ['Fórmula MAX(0, CANTIDAD * VALOR_UNITARIO - MONTO_IMPUTADO).', 'Meses ya cerrados: use una nómina de corrección (cotiza e impone en el mes devengado).'], example: '3 × $950.000 − $2.700.000 = $150.000.' },
};
const ADJ_LABEL: Record<string, string> = { FIXED: 'Nuevo monto base ($)', PERCENT_SUELDO: 'Nuevo porcentaje del sueldo base (%)', UF: 'Nuevo monto base (UF)', UTM: 'Nuevo monto base (UTM)', IMM: 'Nuevo monto base (ingresos mínimos)' };
const STATUS: Record<string, string> = { DRAFT: 'Borrador', TESTING: 'En prueba', PENDING_APPROVAL: 'Pendiente de aprobación', APPROVED: 'Aprobada', ACTIVE: 'Activa', INACTIVE: 'Inactiva', REJECTED: 'Rechazada' };
const MODES: Record<Adjustment['mode'], string> = { FIXED: 'Monto fijo ($)', PERCENT_SUELDO: '% del sueldo base', UF: 'Cantidad de UF', UTM: 'Cantidad de UTM', IMM: 'Cantidad de IMM' };
const OPERATORS = ['+', '-', '*', '/', '(', ')', '=', '<>', '>', '>=', '<', '<=', 'AND', 'OR', 'NOT', 'IF(cond, si, no)', 'ROUND(x)', 'MIN(a, b)', 'MAX(a, b)'];
const nature = (c: Concept) => (c.isEmployerContribution ? 'Aporte institucional' : c.type === 'EARNING' ? 'Haber' : 'Descuento');
// Conceptos legales (isSystem): el motor emite sus líneas según la categoría, no según las marcas del mantenedor.
const classif = (c: Concept) => (c.type === 'EARNING' ? (c.isSystem ? (c.category === 'TAXABLE' ? TAX_CLASSES.IMP_TRIB.label : TAX_CLASSES.NO_IMP.label) : TAX_CLASSES[taxClassOf(c)].label) : c.category === 'LEGAL_DEDUCTION' ? 'Descuento legal' : 'Otro descuento');
const emptyConcept = { lreProposedCode: '' as string | number, weeklyRestBase: false, taxClass: 'IMP_TRIB', code: '', name: '', type: 'EARNING', category: 'TAXABLE', description: '', periodicity: 'MENSUAL', benefitOrigin: 'POLITICA_INSTITUCIONAL', legalInstrument: '', responsible: '', projectedAmount: '', budgetAmount: '', fundingSource: '', budgetCostCenterId: '', isEmployerContribution: false, dataClassCode: '', laborRegimeIds: [] as string[], effectiveFrom: '', effectiveTo: '' };
const emptyVersion = (): Omit<FormulaVersion, 'id' | 'conceptId' | 'version' | 'status' | 'approvedBy' | 'approvedAt' | 'createdBy'> => ({ formulaExpression: '', condition: null, effectiveFrom: '', effectiveTo: null, laborRegimeId: null, legalEntityId: null, priority: 500, conditions: [], coverage: {}, adjustment: null, rounding: 'PESO', dependsOn: [], proportional: false, notes: null, targetGroupId: null, segmentation: null, stage: 'PRE', sequenceStepCode: null });

/** Selector múltiple compacto. */
function Multi({ label, options, value, onChange }: { label: string; options: Array<{ id: string; label: string }>; value: string[] | undefined; onChange: (v: string[]) => void }) {
  return (
    <label>
      {label} <span className="hint">({value?.length ? `${value.length} seleccionado(s)` : 'todos'})</span>
      <select multiple size={4} value={value ?? []} onChange={(e) => onChange([...e.target.selectedOptions].map((o) => o.value))}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );
}

/**
 * CONC-001 — Maestro integral de conceptos de nómina: definición técnica y administrativa,
 * y por versión la cobertura, reajustabilidad, condiciones y fórmula (edición asistida con
 * catálogos de variables, funciones especializadas y operadores), con aprobación y
 * simulación. Los conceptos legales se muestran protegidos: los calcula el motor.
 */
/** LM-3: tratamiento del haber imponible en la base de subsidios según su periodicidad (DFL 44, art. 10). */
const SUBSIDY_BASE = (p: string | null | undefined) => (!p ? 'sin definir (valorizaciones estimadas)' : p === 'MENSUAL' ? 'computable (mensual)' : p === 'EVENTUAL' ? 'excluido (ocasional)' : 'excluido (período superior a un mes)');

export function ConceptMasterPage() {
  const [concepts, setConcepts] = useState<Concept[]>([]);
  const [cat, setCat] = useState<Catalogs | null>(null);
  const [selected, setSelected] = useState<Concept | null>(null);
  const [form, setForm] = useState(emptyConcept);
  const [creating, setCreating] = useState(false);
  const [versions, setVersions] = useState<FormulaVersion[]>([]);
  const [draft, setDraft] = useState(emptyVersion());
  const [editingVersion, setEditingVersion] = useState<string | null>(null);
  const [validation, setValidation] = useState<{ errors: string[]; variables: string[]; functions: string[] } | null>(null);
  const [focus, setFocus] = useState<{ field: 'formula' | number } >({ field: 'formula' });
  const [simulating, setSimulating] = useState<FormulaVersion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [onlyLibrary, setOnlyLibrary] = useState(false);
  const [dup, setDup] = useState<null | { code: string; name: string; description: string; effectiveFrom: string; effectiveTo: string; formulaVersion: string; adjustmentAmount: string }>(null);
  const [accDeps, setAccDeps] = useState<AccDependency[]>([]);
  const [assoc, setAssoc] = useState({ accumulatorId: '', effectiveFrom: '', activate: true });
  // SEQ-001: pasos configurables de planes activos o en borrador (destino posible de la fórmula).
  const [seqSteps, setSeqSteps] = useState<Array<{ code: string; name: string; zone: string; sequence: number; planVersion: number; planStatus: string }>>([]);
  useEffect(() => { api.get<{ configurableSteps: typeof seqSteps }>('/payroll-sequence/catalog').then((c) => setSeqSteps(c.configurableSteps)).catch(() => setSeqSteps([])); }, []);

  async function loadConcepts() {
    setConcepts(await api.get<Concept[]>('/payroll-concepts'));
  }
  useEffect(() => {
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    Promise.all([
      api.get<Concept[]>('/payroll-concepts'), api.get<LegalEntity[]>('/legal-entities'), api.get<LaborRegime[]>('/labor-regimes'), safe(api.get<StaffCategory[]>('/staff-categories'), []),
      safe(api.get<Department[]>('/departments'), []), safe(api.get<Position[]>('/positions'), []), safe(api.get<CostCenter[]>('/cost-centers'), []), api.get<Employee[]>('/employees'),
      safe(api.get<FunctionCatalog>('/payroll-engine/functions'), null), api.get<{ legalConcepts: string[]; variables: { engine: Array<{ code: string; description: string }>; parameters: string[] }; segmentations?: Var[] }>('/payroll-engine/algorithms'),
      safe(api.get<Array<{ code: string; name: string }>>('/payroll-data/catalog'), []),
      safe(api.get<TargetGroupRef[]>('/target-groups'), []), safe(api.get<AccumulatorRef[]>('/accumulators'), []),
    ]).then(([c, entities, regimes, categories, departments, positions, costCenters, employees, functions, alg, classes, groups, accumulators]) => {
      setConcepts(c);
      const v = alg.variables as unknown as { engine: Var[]; parameters: string[]; legal?: Var[]; concepts?: Var[]; accumulators?: Array<Var & { availableInPost: boolean; availableInPre?: boolean; kind?: string; legalEntityId?: string | null; legalEntityName?: string | null }>; occurrence?: Var[] };
      setCat({ entities, regimes, categories, departments, positions, costCenters, employees, functions, engineVariables: v.engine, parameters: v.parameters, legalConcepts: alg.legalConcepts, classes,
        legalVars: v.legal ?? [], conceptVars: v.concepts ?? [], accumulatorVars: v.accumulators ?? [], occurrenceVars: v.occurrence ?? [], segmentations: (alg as unknown as { segmentations?: Var[] }).segmentations ?? [], groups, accumulators });
    }).catch((err) => setError(err instanceof ApiError ? err.message : 'No se pudo cargar el maestro'));
  }, []);

  // SEQ-002: apertura directa desde Define Cálculo Nómina → Secuencia de ejecución (?concept=CODIGO).
  const [deepLinked, setDeepLinked] = useState(false);
  useEffect(() => {
    if (deepLinked || !concepts.length) return;
    const code = new URLSearchParams(window.location.search).get('concept');
    const c = code ? concepts.find((x) => x.code === code) : undefined;
    setDeepLinked(true);
    if (c) void open(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [concepts]);
  const isLegal = (c: Concept | null) => !!c && (c.isSystem || !!cat?.legalConcepts.includes(c.code));
  const listed = concepts.filter((c) => (!filter || `${c.code} ${c.name}`.toLowerCase().includes(filter.toLowerCase())) && (!onlyLibrary || c.isLibraryModel))
    .sort((a, b) => (onlyLibrary ? (a.calcFormat ?? '').localeCompare(b.calcFormat ?? '') : 0));
  const configurable = concepts.filter((c) => !isLegal(c) && c.id !== selected?.id);

  async function open(c: Concept) {
    setError(null); setInfo(null); setCreating(false); setSelected(c); setSimulating(null);
    setForm({ ...emptyConcept, ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v ?? ''])), taxClass: taxClassOf(c), laborRegimeIds: c.laborRegimes.map((r) => r.laborRegimeId), effectiveFrom: c.effectiveFrom?.slice(0, 10) ?? '', effectiveTo: c.effectiveTo?.slice(0, 10) ?? '' } as typeof emptyConcept);
    setVersions(await api.get<FormulaVersion[]>(`/payroll-formulas?conceptId=${c.id}`));
    setDraft(emptyVersion()); setEditingVersion(null); setValidation(null);
    setAccDeps(await api.get<AccDependency[]>('/accumulators/dependencies').catch(() => []));
  }

  /** CT-HAB-01 · «Duplicar concepto»: copia configuración y fórmula como concepto nuevo, con su versión 1 en borrador. */
  function startDuplicate() {
    const v = [...versions].filter((x) => x.status !== 'REJECTED').sort((a, b) => b.version - a.version)[0];
    setDup({ code: '', name: '', description: selected?.description ?? '', effectiveFrom: `${new Date().toISOString().slice(0, 7)}-01`, effectiveTo: '', formulaVersion: v ? String(v.version) : '', adjustmentAmount: '' });
    setError(null); setInfo(null);
  }
  async function duplicate() {
    if (!dup || !selected) return;
    setError(null); setInfo(null);
    try {
      const out = await api.post<{ concept: Concept; next: string }>(`/payroll-concepts/${selected.id}/duplicate`, {
        code: dup.code, name: dup.name, description: dup.description || undefined, effectiveFrom: dup.effectiveFrom, effectiveTo: dup.effectiveTo || undefined,
        formulaVersion: dup.formulaVersion ? Number(dup.formulaVersion) : undefined, adjustmentAmount: dup.adjustmentAmount === '' ? undefined : Number(dup.adjustmentAmount),
      });
      setDup(null); setOnlyLibrary(false);
      await loadConcepts();
      await open(out.concept);
      setInfo(`Concepto ${out.concept.code} creado. ${out.next}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo duplicar el concepto');
    }
  }

  async function saveConcept() {
    setError(null); setInfo(null);
    const body: Record<string, unknown> = { ...form, projectedAmount: form.projectedAmount === '' ? undefined : Number(form.projectedAmount), budgetAmount: form.budgetAmount === '' ? undefined : Number(form.budgetAmount) };
    body.lreProposedCode = form.lreProposedCode === '' ? null : Number(form.lreProposedCode);
    if (form.type !== 'EARNING' || !TAX_CLASSES[form.taxClass]?.pension) body.weeklyRestBase = false;
    for (const k of ['budgetCostCenterId', 'dataClassCode', 'legalInstrument', 'responsible', 'fundingSource', 'description', 'effectiveFrom', 'effectiveTo', 'periodicity']) if (body[k] === '') delete body[k];
    // Naturaleza imponible (AFP, salud y cesantía) y tributable: marcas independientes.
    delete body.taxClass;
    if (form.type === 'EARNING') { const t = TAX_CLASSES[form.taxClass] ?? TAX_CLASSES.IMP_TRIB; Object.assign(body, { category: t.pension ? 'TAXABLE' : 'NON_TAXABLE', pensionTaxable: t.pension, healthTaxable: t.pension, afcTaxable: t.pension, incomeTaxable: t.income }); }
    try {
      const saved = creating ? await api.post<Concept>('/payroll-concepts', { ...body, calculationMode: 'FORMULA' }) : await api.patch<Concept>(`/payroll-concepts/${selected!.id}`, isLegal(selected) ? { description: form.description, legalInstrument: form.legalInstrument || undefined, responsible: form.responsible || undefined, lreProposedCode: body.lreProposedCode, ...(form.periodicity ? { periodicity: form.periodicity } : {}) } : body);
      await loadConcepts();
      setInfo('Concepto guardado.');
      await open(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el concepto');
    }
  }

  const versionBody = () => ({
    conceptId: selected!.id, formulaExpression: draft.formulaExpression, laborRegimeId: draft.laborRegimeId || undefined, legalEntityId: draft.legalEntityId || undefined, priority: draft.priority,
    effectiveFrom: draft.effectiveFrom, effectiveTo: draft.effectiveTo || undefined, conditions: (draft.conditions ?? []).filter((c) => c.expression.trim()),
    coverage: draft.coverage ?? {}, adjustment: draft.adjustment ?? undefined, rounding: draft.rounding, dependsOn: draft.dependsOn, proportional: draft.proportional, notes: draft.notes || undefined,
    targetGroupId: draft.targetGroupId || null, segmentation: draft.segmentation || null, stage: draft.stage || 'PRE', sequenceStepCode: draft.sequenceStepCode || null,
  });

  async function validate() {
    setError(null);
    try { setValidation(await api.post('/payroll-formulas/validate', { ...versionBody(), effectiveFrom: draft.effectiveFrom || '2000-01-01' })); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo validar'); }
  }

  async function saveVersion() {
    setError(null); setInfo(null);
    try {
      if (editingVersion) await api.patch(`/payroll-formulas/${editingVersion}`, versionBody());
      else await api.post('/payroll-formulas', versionBody());
      setInfo('Versión guardada como borrador. Envíela a prueba, simúlela y apruébela antes de activarla.');
      setVersions(await api.get<FormulaVersion[]>(`/payroll-formulas?conceptId=${selected!.id}`));
      setDraft(emptyVersion()); setEditingVersion(null); setValidation(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar la versión');
    }
  }

  async function transition(v: FormulaVersion, action: string) {
    setError(null); setInfo(null);
    try {
      await api.post(`/payroll-formulas/${v.id}/${action}`, {});
      setVersions(await api.get<FormulaVersion[]>(`/payroll-formulas?conceptId=${selected!.id}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Acción no permitida');
    }
  }

  function edit(v: FormulaVersion) {
    setEditingVersion(v.id);
    setDraft({ ...v, effectiveFrom: v.effectiveFrom.slice(0, 10), effectiveTo: v.effectiveTo?.slice(0, 10) ?? null, conditions: v.conditions ?? [], coverage: v.coverage ?? {} });
    setValidation(null);
  }

  /** Inserta un elemento del catálogo en la fórmula o en la condición con el foco. */
  function insert(text: string) {
    const t = text.replace('cond, si, no', '').replace('(x)', '()').replace('(a, b)', '()');
    if (focus.field === 'formula') setDraft({ ...draft, formulaExpression: `${draft.formulaExpression}${draft.formulaExpression && !draft.formulaExpression.endsWith(' ') ? ' ' : ''}${t}` });
    else {
      const conds = [...(draft.conditions ?? [])];
      const c = conds[focus.field];
      if (c) conds[focus.field] = { ...c, expression: `${c.expression}${c.expression && !c.expression.endsWith(' ') ? ' ' : ''}${t}` };
      setDraft({ ...draft, conditions: conds });
    }
  }
  const cov = draft.coverage ?? {};
  const setCov = (k: keyof Coverage, v: unknown) => setDraft({ ...draft, coverage: { ...cov, [k]: v } });
  const variables = useMemo(() => [
    ...(cat?.engineVariables ?? []).map((v) => ({ code: v.code, hint: v.description })),
    ...(cat?.functions?.temporal ?? []).map((t) => ({ code: t.code, hint: t.description })),
    ...(draft.adjustment ? [{ code: 'MONTO_BASE', hint: 'Monto base según la reajustabilidad' }] : []),
    ...(cat?.parameters ?? []).map((p) => ({ code: p, hint: 'Parámetro configurable' })),
    ...(cat?.legalVars ?? []).map((v) => ({ code: v.code, hint: `Parámetro legal vigente: ${v.description}` })),
    ...(cat?.conceptVars ?? []).map((v) => ({ code: v.code, hint: v.description })),
    // ACUM-01: acumuladores legibles en la etapa de la versión; los LOCALES, solo los de la empresa de la versión.
    ...(cat?.accumulatorVars ?? []).filter((a) => (draft.stage === 'POST' ? a.availableInPost : a.availableInPre) && (!a.legalEntityId || a.legalEntityId === draft.legalEntityId))
      .map((a) => ({ code: a.code, hint: `Acumulador ${a.kind === 'LOCAL' ? `local de ${a.legalEntityName}` : (a.kind ?? '').toLowerCase()}: ${a.description} (etapa ${draft.stage})` })),
    ...(draft.segmentation === 'OCURRENCIA' ? (cat?.occurrenceVars ?? []).map((v) => ({ code: v.code, hint: v.description })) : []),
    ...draft.dependsOn.flatMap((d) => [
      { code: d, hint: 'Monto calculado del concepto del que depende (con su proporcionalidad)' },
      { code: `${d}_TEORICO`, hint: 'Monto teórico (mes completo) del concepto del que depende: úselo en fórmulas proporcionales' },
    ]),
  ], [cat, draft.adjustment, draft.dependsOn, draft.stage, draft.segmentation, draft.legalEntityId]);

  return (
    <div>
      <h1>Maestro de conceptos de nómina</h1>
      <p className="hint">
        Haberes, descuentos y aportes institucionales. Los conceptos legales (protegidos) los calculan los algoritmos del régimen;
        los demás se definen aquí, con versiones aprobadas y fórmulas que solo consultan Clases de Datos. Las Clases de Datos se
        consultan en su propio catálogo.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="hint">{info}</p>}
      <div className="page-header">
        <input placeholder="Buscar concepto…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button type="button" className={onlyLibrary ? '' : 'secondary'} onClick={() => setOnlyLibrary(!onlyLibrary)} title="Un concepto modelo por formato de cálculo (F01–F10), para consultar, practicar y duplicar">{onlyLibrary ? 'Ver todos los conceptos' : 'Biblioteca de formatos (F01–F10)'}</button>
        <button type="button" onClick={() => { setCreating(true); setSelected(null); setForm(emptyConcept); setVersions([]); setError(null); }}>Nuevo concepto</button>
      </div>
      <table className="table">
        <thead><tr><th>Código</th><th>Concepto</th><th>Naturaleza</th><th>Clasificación</th><th>Base de subsidios</th><th>Origen</th><th>Clase de Datos</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {listed.map((c) => (
            <tr key={c.id} style={{ background: selected?.id === c.id ? '#eef2ff' : undefined }}>
              <td>{c.code}</td>
              <td>{c.name}{isLegal(c) && <div className="hint">Algoritmo legal protegido</div>}
                {c.isLibraryModel && <div className="hint"><strong>Modelo {c.calcFormat}</strong> · {FORMATS[c.calcFormat ?? ''] ?? ''} · solo consulta y práctica</div>}
                {c.lreProposedCode ? <div className="hint">LRE {c.lreProposedCode}{c.weeklyRestBase ? ' · semana corrida' : ''}</div> : null}
                {!c.isLibraryModel && c.calcFormat && <div className="hint">Formato {c.calcFormat}{c.duplicatedFromId ? ` · copia de ${concepts.find((x) => x.id === c.duplicatedFromId)?.code ?? 'otro concepto'} v${c.duplicatedFromVersion ?? ''}` : ''}</div>}</td>
              <td>{nature(c)}</td>
              <td>{classif(c)}</td>
              <td>{c.type === 'EARNING' && c.category === 'TAXABLE' ? SUBSIDY_BASE(c.periodicity) : '—'}</td>
              <td>{isLegal(c) ? 'Legal' : c.benefitOrigin ? ORIGIN[c.benefitOrigin] : '—'}</td>
              <td>{c.dataClassCode ?? '—'}</td>
              <td>{c.isActive ? 'Activo' : 'Inactivo'}</td>
              <td><button type="button" onClick={() => open(c)}>Ver</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {(creating || selected) && cat && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{creating ? 'Nuevo concepto' : `${selected!.code} — ${selected!.name}`}</h2>
          {selected?.isLibraryModel && (
            <p className="hint" style={{ background: '#fff7e6', padding: 8, borderRadius: 6 }}>
              <strong>Modelo {selected.calcFormat} de la biblioteca de formatos ({FORMATS[selected.calcFormat ?? '']}).</strong> Es material de consulta y práctica:
              no se envía a aprobación, no se activa, no recibe novedades reales y su clasificación está protegida. Para crear su propio concepto use «Duplicar concepto»,
              y practique antes con «Simulador ficticio» en la versión.
            </p>
          )}
          {selected?.calcFormat && FORMAT_GUIDE[selected.calcFormat] && (
            <div className="hint" style={{ background: '#eef6ff', padding: 8, borderRadius: 6 }}>
              <strong>Cómo parametrizar {selected.calcFormat} · {FORMATS[selected.calcFormat]}:</strong> {FORMAT_GUIDE[selected.calcFormat].use}
              <ol style={{ margin: '4px 0 4px 18px' }}>{FORMAT_GUIDE[selected.calcFormat].steps.map((s) => <li key={s}>{s}</li>)}</ol>
              Ejemplo: {FORMAT_GUIDE[selected.calcFormat].example} · Para un concepto nuevo con esta estructura: «Duplicar concepto» → ajuste el monto base → simule → A prueba → aprobación por otra persona → Activar.
              El tratamiento imponible, tributable y LRE se define y valida en cada concepto: dos conceptos del mismo formato pueden tener tratamientos distintos.
            </div>
          )}
          {selected && !isLegal(selected) && !dup && <div className="form-actions" style={{ justifyContent: 'flex-start' }}><button type="button" onClick={startDuplicate}>Duplicar concepto</button></div>}
          {selected && dup && (() => {
            const v = versions.find((x) => String(x.version) === dup.formulaVersion);
            return (
              <div className="card" style={{ border: '2px solid #4f46e5' }}>
                <h3 style={{ marginTop: 0 }}>Duplicar {selected.code}</h3>
                <p className="hint">Se copia la configuración, la clasificación legal y la fórmula de la versión elegida. No se copian resultados, pagos, novedades, simulaciones ni historiales. El concepto nuevo nace con su versión 1 en <strong>borrador</strong>: pruébelo y simúlelo antes de enviarlo a aprobación.</p>
                <div className="form-grid">
                  <label>Código nuevo<input value={dup.code} onChange={(e) => setDup({ ...dup, code: e.target.value.toUpperCase() })} maxLength={40} placeholder="Ej. BONO_PIEZAS" /></label>
                  <label>Nombre<input value={dup.name} onChange={(e) => setDup({ ...dup, name: e.target.value })} maxLength={150} placeholder="Ej. Bono por piezas terminadas" /></label>
                  <label>Versión a copiar<select value={dup.formulaVersion} onChange={(e) => setDup({ ...dup, formulaVersion: e.target.value, adjustmentAmount: '' })}>{versions.filter((x) => x.status !== 'REJECTED').map((x) => <option key={x.id} value={x.version}>v{x.version} · {STATUS[x.status] ?? x.status} · {x.formulaExpression}</option>)}</select></label>
                  {v?.adjustment && <label>{ADJ_LABEL[v.adjustment.mode] ?? 'Nuevo monto base'}<input type="number" step="any" value={dup.adjustmentAmount} onChange={(e) => setDup({ ...dup, adjustmentAmount: e.target.value })} placeholder={`Actual: ${v.adjustment.amount}`} /></label>}
                  <label>Vigente desde<input type="date" value={dup.effectiveFrom} onChange={(e) => setDup({ ...dup, effectiveFrom: e.target.value })} /></label>
                  <label>Vigente hasta (opcional)<input type="date" value={dup.effectiveTo} onChange={(e) => setDup({ ...dup, effectiveTo: e.target.value })} /></label>
                  <label style={{ gridColumn: '1 / -1' }}>Descripción<input value={dup.description} onChange={(e) => setDup({ ...dup, description: e.target.value })} maxLength={300} /></label>
                </div>
                <p className="hint">Clasificación que se copia (protegida): {classif(selected)} · {nature(selected)}. Las condiciones, la cobertura y los parámetros se ajustan después en la versión 1 (borrador) de la copia.</p>
                <div className="form-actions"><button type="button" onClick={duplicate}>Crear copia en borrador</button><button type="button" className="secondary" onClick={() => setDup(null)}>Cancelar</button></div>
              </div>
            );
          })()}
          {isLegal(selected) && <p className="hint">Concepto legal: su naturaleza, clasificación y cálculo los define el algoritmo legal del régimen (ver Def. Proc. Cálculo → Algoritmos legales). Solo se edita su descripción administrativa.</p>}
          <h3>A. Definición técnica</h3>
          <div className="form-grid">
            <label>Código<input value={form.code} disabled={!creating} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={30} /></label>
            <label>Denominación<input value={form.name} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Naturaleza
              <select value={form.isEmployerContribution ? 'APORTE' : form.type} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, type: e.target.value === 'EARNING' ? 'EARNING' : 'DEDUCTION', isEmployerContribution: e.target.value === 'APORTE', category: e.target.value === 'EARNING' ? 'TAXABLE' : 'OTHER_DEDUCTION' })}>
                <option value="EARNING">Haber</option><option value="DEDUCTION">Descuento</option><option value="APORTE">Aporte institucional (cargo del empleador)</option>
              </select>
            </label>
            {form.type === 'EARNING' && (
              <label>Naturaleza imponible y tributable
                <select value={form.taxClass} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, taxClass: e.target.value, category: TAX_CLASSES[e.target.value].pension ? 'TAXABLE' : 'NON_TAXABLE' })}>
                  {Object.entries(TAX_CLASSES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              </label>
            )}
            <label>Periodicidad
              <select value={form.periodicity ?? ''} onChange={(e) => setForm({ ...form, periodicity: e.target.value })}>
                {!form.periodicity && <option value="">Sin definir</option>}
                {['MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'EVENTUAL'].map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
              </select>
              {form.type === 'EARNING' && form.category === 'TAXABLE' && <span className="hint">Base de subsidios: {SUBSIDY_BASE(form.periodicity)}. Una gratificación anticipada mes a mes es mensual (SUSESO, Dict. 42019-2008).</span>}
            </label>
            <label>Clase de Datos relacionada
              <select value={form.dataClassCode} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, dataClassCode: e.target.value })}>
                <option value="">—</option>{cat.classes.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
              </select>
            </label>
            <label>Código LRE propuesto
              <input type="number" value={form.lreProposedCode} onChange={(e) => setForm({ ...form, lreProposedCode: e.target.value })} placeholder="Ej. 2111" />
              <span className="hint">{form.isEmployerContribution ? 'Aporte del empleador: 41xx.' : form.type === 'DEDUCTION' ? 'Descuento: 3xxx.' : `Según la clasificación: ${({ IMP_TRIB: '21xx', IMP_NO_TRIB: '22xx', NO_IMP: '23xx', NO_IMP_TRIB: '24xx' } as Record<string, string>)[form.taxClass] ?? '2xxx'}.`} GPR lo valida; lo aprueba el mapeo LRE (Nómina → Libros → Configuración LRE).</span>
            </label>
            {form.type === 'EARNING' && !form.isEmployerContribution && TAX_CLASSES[form.taxClass]?.pension && !isLegal(selected) && (
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={!!form.weeklyRestBase} onChange={(e) => setForm({ ...form, weeklyRestBase: e.target.checked })} />
                Integra la base de la semana corrida (art. 45)
                <span className="hint">Solo remuneraciones variables principales y ordinarias devengadas diariamente (comisiones, tratos, bono diario). No: bonos mensuales por metas, gratificación, reembolsos.</span>
              </label>
            )}
            <Multi label="Régimen jurídico aplicable" options={cat.regimes.map((r) => ({ id: r.id, label: r.name }))} value={form.laborRegimeIds} onChange={(v) => setForm({ ...form, laborRegimeIds: v })} />
            <label>Vigente desde<input type="date" value={form.effectiveFrom} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
            <label>Vigente hasta<input type="date" value={form.effectiveTo} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} /></label>
          </div>
          <h3>B. Definición administrativa</h3>
          <div className="form-grid">
            <label>Origen del beneficio
              <select value={form.benefitOrigin} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, benefitOrigin: e.target.value })}>
                {Object.entries(ORIGIN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>Instrumento que lo respalda<input value={form.legalInstrument} onChange={(e) => setForm({ ...form, legalInstrument: e.target.value })} maxLength={300} /></label>
            <label>Responsable de administración<input value={form.responsible} onChange={(e) => setForm({ ...form, responsible: e.target.value })} maxLength={150} /></label>
            <label>Monto proyectado anual ($)<input type="number" value={form.projectedAmount} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, projectedAmount: e.target.value })} /></label>
            <label>Presupuesto disponible ($)<input type="number" value={form.budgetAmount} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, budgetAmount: e.target.value })} /></label>
            <label>Fuente de financiamiento<input value={form.fundingSource} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, fundingSource: e.target.value })} maxLength={150} /></label>
            <label>Centro de costo presupuestario
              <select value={form.budgetCostCenterId} disabled={isLegal(selected)} onChange={(e) => setForm({ ...form, budgetCostCenterId: e.target.value })}>
                <option value="">—</option>{cat.costCenters.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
              </select>
            </label>
            <label style={{ gridColumn: '1 / -1' }}>Descripción<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={300} /></label>
          </div>
          <div className="form-actions"><button type="button" onClick={saveConcept}>Guardar concepto</button></div>
          {selected && !creating && <ConceptAccountingSection conceptId={selected.id} conceptCode={selected.code} />}

          {selected && !isLegal(selected) && (
            <>
              <h3>Versiones (cobertura, reajustabilidad, condiciones y fórmula)</h3>
              <table className="table nested">
                <thead><tr><th>Versión</th><th>Vigencia</th><th>Fórmula</th><th>Grupo / Splitter / etapa</th><th>Condiciones</th><th>Estado</th><th>Acciones</th></tr></thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version}</td>
                      <td>{v.effectiveFrom.slice(0, 10)} a {v.effectiveTo?.slice(0, 10) ?? 'vigente'}</td>
                      <td style={{ fontFamily: 'monospace', maxWidth: 320 }}>{v.formulaExpression}</td>
                      <td className="hint">{cat.groups.find((g) => g.id === v.targetGroupId)?.code ?? 'Todos'}<div>{v.segmentation ?? (v.proportional ? 'PROPORCIONAL_SEGMENTO' : 'NO_AFECTADO')} · {v.stage ?? 'PRE'}{v.sequenceStepCode ? ` · ${v.sequenceStepCode}` : ''}</div></td>
                      <td>{(v.conditions ?? []).map((c) => <div key={c.code} className="hint">{c.code}: {c.label}</div>)}</td>
                      <td>{STATUS[v.status] ?? v.status}{v.approvedBy ? <div className="hint">Aprobada por {v.approvedBy}</div> : null}</td>
                      <td className="row-actions">
                        {v.status === 'DRAFT' && <><button type="button" onClick={() => edit(v)}>Editar</button><button type="button" onClick={() => transition(v, 'submit-test')}>A prueba</button></>}
                        {v.status === 'TESTING' && !selected.isLibraryModel && <button type="button" onClick={() => transition(v, 'submit-approval')}>Enviar a aprobación</button>}
                        {selected.isLibraryModel && <span className="hint">Modelo: no se aprueba ni activa</span>}
                        {v.status === 'PENDING_APPROVAL' && <><button type="button" onClick={() => transition(v, 'approve')}>Aprobar</button><button type="button" onClick={() => transition(v, 'reject')}>Rechazar</button></>}
                        {v.status === 'APPROVED' && <button type="button" onClick={() => transition(v, 'activate')}>Activar</button>}
                        {v.status === 'ACTIVE' && <button type="button" onClick={() => transition(v, 'deactivate')}>Desactivar</button>}
                        {['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(v.status) && !selected.isLibraryModel && <button type="button" onClick={() => setSimulating(v)}>Simular</button>}
                        {['DRAFT', 'TESTING', 'PENDING_APPROVAL', 'APPROVED'].includes(v.status) && <a className="btn" href={`/payroll-simulator?formulas=${v.id}`} title="Simulación con un colaborador ficticio: sin datos reales y sin activar la versión">Simulador ficticio</a>}
                      </td>
                    </tr>
                  ))}
                  {versions.length === 0 && <tr><td colSpan={7} className="empty">Sin versiones: defina la primera abajo.</td></tr>}
                </tbody>
              </table>

              {simulating && <ConceptSimulationPanel formula={simulating} concept={selected} onClose={() => setSimulating(null)} />}

              <h3>Acumuladores</h3>
              <div className="form-grid">
                <div><strong>Acumuladores que alimenta</strong><div className="hint">{accDeps.filter((d) => d.feeds.includes(selected.code)).map((d) => d.code).join(', ') || '— (ninguno con las versiones activas)'}</div></div>
                <div><strong>Acumuladores que consulta</strong><div className="hint">{[...new Set(versions.flatMap((v) => (v.formulaExpression.match(/ACUM_[A-Z0-9_]+/g) ?? [])))].join(', ') || '—'}</div></div>
              </div>
              <div className="form-grid">
                <label>Asociar a un acumulador configurable
                  <select value={assoc.accumulatorId} onChange={(e) => setAssoc({ ...assoc, accumulatorId: e.target.value })}><option value="">Seleccionar…</option>{cat.accumulators.filter((a) => a.kind === 'CONFIGURABLE').map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select>
                </label>
                <label>Desde<input type="date" value={assoc.effectiveFrom} onChange={(e) => setAssoc({ ...assoc, effectiveFrom: e.target.value })} /></label>
                <label><span><input type="checkbox" checked={assoc.activate} onChange={(e) => setAssoc({ ...assoc, activate: e.target.checked })} /> Activar la nueva versión del acumulador</span></label>
                <div className="form-actions"><button type="button" disabled={!assoc.accumulatorId || !assoc.effectiveFrom} onClick={async () => {
                  setError(null); setInfo(null);
                  try { await api.post(`/accumulators/${assoc.accumulatorId}/associate`, { conceptCode: selected.code, effectiveFrom: assoc.effectiveFrom, activate: assoc.activate }); setAccDeps(await api.get<AccDependency[]>('/accumulators/dependencies')); setInfo(`${selected.code} asociado al acumulador.`); }
                  catch (err) { setError(err instanceof ApiError ? err.message : 'No se pudo asociar'); }
                }}>Asociar</button></div>
              </div>

              <h3>{editingVersion ? 'Editar borrador' : 'Nueva versión'}</h3>
              <h4>B. Grupo objetivo, Splitter y etapa</h4>
              <div className="form-grid">
                <label>Grupo objetivo (Clases de Datos)
                  <select value={draft.targetGroupId ?? ''} onChange={(e) => setDraft({ ...draft, targetGroupId: e.target.value || null })}>
                    <option value="">Sin grupo (todos los de la cobertura)</option>
                    {cat.groups.filter((g) => g.isActive).map((g) => <option key={g.id} value={g.id}>{g.code} — {g.name}{g.versions.some((v) => v.status === 'ACTIVE') ? '' : ' (sin versión activa)'}</option>)}
                  </select>
                </label>
                <label>Comportamiento frente al Splitter
                  <select value={draft.segmentation ?? ''} onChange={(e) => setDraft({ ...draft, segmentation: e.target.value || null, proportional: e.target.value ? ['PROPORCIONAL_SEGMENTO', 'CONDICIONAL_VIGENCIA'].includes(e.target.value) : draft.proportional })}>
                    <option value="">Según «proporcional a días trabajados»</option>
                    {cat.segmentations.map((s) => <option key={s.code} value={s.code}>{s.description}</option>)}
                  </select>
                </label>
                <label>Etapa de cálculo
                  <select value={draft.stage} onChange={(e) => setDraft({ ...draft, stage: e.target.value })}>
                    <option value="PRE">PRE — antes de las bases legales (haberes imponibles y tributables)</option>
                    <option value="POST">POST — después de bases e impuesto (descuentos, aportes, con acumuladores)</option>
                  </select>
                </label>
                <label>Paso de ejecución (secuencia)
                  <select value={draft.sequenceStepCode ?? ''} onChange={(e) => setDraft({ ...draft, sequenceStepCode: e.target.value || null })}>
                    <option value="">{draft.stage === 'POST' ? 'CORE-FORMULAS-POST (paso base de la etapa POST)' : 'CORE-FORMULAS (paso base de la etapa PRE)'}</option>
                    {seqSteps.filter((s) => s.zone === (draft.stage || 'PRE')).filter((s, i, a) => a.findIndex((x) => x.code === s.code) === i).map((s) => <option key={s.code} value={s.code}>{s.code} · {s.name} (posición {s.sequence}, plan v{s.planVersion} {s.planStatus.toLowerCase()})</option>)}
                  </select>
                </label>
              </div>
              <h4>C. Cobertura (beneficiarios)</h4>
              <div className="form-grid">
                <Multi label="Empleador" options={cat.entities.map((l) => ({ id: l.id, label: l.name }))} value={cov.legalEntityIds} onChange={(v) => setCov('legalEntityIds', v)} />
                <Multi label="Régimen jurídico" options={cat.regimes.map((r) => ({ id: r.id, label: r.name }))} value={cov.laborRegimeIds} onChange={(v) => setCov('laborRegimeIds', v)} />
                <Multi label="Estamento" options={cat.categories.map((s) => ({ id: s.id, label: s.name }))} value={cov.staffCategoryIds} onChange={(v) => setCov('staffCategoryIds', v)} />
                <Multi label="Área" options={cat.departments.map((d) => ({ id: d.id, label: d.name }))} value={cov.departmentIds} onChange={(v) => setCov('departmentIds', v)} />
                <Multi label="Cargo" options={cat.positions.map((p) => ({ id: p.id, label: p.title }))} value={cov.positionIds} onChange={(v) => setCov('positionIds', v)} />
                <Multi label="Centro de costo" options={cat.costCenters.map((c) => ({ id: c.id, label: `${c.code} — ${c.name}` }))} value={cov.costCenterIds} onChange={(v) => setCov('costCenterIds', v)} />
                <Multi label="Colaboradores (individual)" options={cat.employees.map((e) => ({ id: e.id, label: `${e.firstName} ${e.lastName}` }))} value={cov.employeeIds} onChange={(v) => setCov('employeeIds', v)} />
                <Multi label="Exclusiones autorizadas" options={cat.employees.map((e) => ({ id: e.id, label: `${e.firstName} ${e.lastName}` }))} value={cov.excludedEmployeeIds} onChange={(v) => setCov('excludedEmployeeIds', v)} />
                {!!cov.excludedEmployeeIds?.length && <label>Autorización o motivo de la exclusión<input value={cov.exclusionReason ?? ''} onChange={(e) => setCov('exclusionReason', e.target.value)} /></label>}
              </div>
              <h4>D. Reajustabilidad</h4>
              <div className="form-grid">
                <label>Modalidad
                  <select value={draft.adjustment?.mode ?? ''} onChange={(e) => setDraft({ ...draft, adjustment: e.target.value ? { ...(draft.adjustment ?? { amount: 0 }), mode: e.target.value as Adjustment['mode'] } : null })}>
                    <option value="">Sin monto base (la fórmula define el monto)</option>{Object.entries(MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                {draft.adjustment && (
                  <>
                    <label>Monto base<input type="number" step="any" value={draft.adjustment.amount} onChange={(e) => setDraft({ ...draft, adjustment: { ...draft.adjustment!, amount: Number(e.target.value) } })} /></label>
                    <label>Periodicidad del reajuste<input value={draft.adjustment.periodicity ?? ''} onChange={(e) => setDraft({ ...draft, adjustment: { ...draft.adjustment!, periodicity: e.target.value } })} /></label>
                    <label>Fecha de aplicación<input type="date" value={draft.adjustment.applicationDate ?? ''} onChange={(e) => setDraft({ ...draft, adjustment: { ...draft.adjustment!, applicationDate: e.target.value } })} /></label>
                    <label style={{ gridColumn: '1 / -1' }}>Regla de actualización<input value={draft.adjustment.rule ?? ''} onChange={(e) => setDraft({ ...draft, adjustment: { ...draft.adjustment!, rule: e.target.value } })} /></label>
                    <p className="hint" style={{ gridColumn: '1 / -1' }}>La fórmula usa el monto base como MONTO_BASE (UF, UTM e IMM con su valor legal vigente del período).</p>
                  </>
                )}
              </div>
              <h4>E. Condiciones y fórmula</h4>
              <div className="card">
                <strong>Catálogos</strong> <span className="hint">(se insertan en el campo con foco: {focus.field === 'formula' ? 'fórmula' : `condición ${focus.field + 1}`})</span>
                <div><span className="hint">Variables:</span> {variables.map((v) => <button key={v.code} type="button" title={v.hint} onClick={() => insert(v.code)}>{v.code}</button>)}</div>
                <div><span className="hint">Funciones:</span> {cat.functions?.functions.map((f) => <button key={f.code} type="button" title={`${f.description} · ${f.dataClass} · ${f.missing}`} onClick={() => insert(`${f.code}(${f.params.map((p) => (p.type === 'PERIODO' ? 'PERIODO' : p.type === 'FECHA' ? 'FIN_PERIODO' : `'${p.name}'`)).join(', ')})`)}>{f.code}</button>)}</div>
                <div><span className="hint">Operadores:</span> {OPERATORS.map((o) => <button key={o} type="button" onClick={() => insert(o)}>{o}</button>)}</div>
              </div>
              {(draft.conditions ?? []).map((c, i) => (
                <div key={i} className="form-grid">
                  <label>Código<input value={c.code} onChange={(e) => { const cs = [...draft.conditions!]; cs[i] = { ...c, code: e.target.value.toUpperCase() }; setDraft({ ...draft, conditions: cs }); }} /></label>
                  <label>Condición {i + 1}<input value={c.label} onChange={(e) => { const cs = [...draft.conditions!]; cs[i] = { ...c, label: e.target.value }; setDraft({ ...draft, conditions: cs }); }} /></label>
                  <label style={{ gridColumn: 'span 2' }}>Expresión (debe resultar verdadera)<input value={c.expression} style={{ fontFamily: 'monospace' }} onFocus={() => setFocus({ field: i })} onChange={(e) => { const cs = [...draft.conditions!]; cs[i] = { ...c, expression: e.target.value }; setDraft({ ...draft, conditions: cs }); }} /></label>
                  <div className="form-actions"><button type="button" onClick={() => setDraft({ ...draft, conditions: draft.conditions!.filter((_, j) => j !== i) })}>Quitar</button></div>
                </div>
              ))}
              <button type="button" onClick={() => setDraft({ ...draft, conditions: [...(draft.conditions ?? []), { code: `C${(draft.conditions?.length ?? 0) + 1}`, label: '', expression: '' }] })}>Agregar condición</button>
              <div className="form-grid">
                <label style={{ gridColumn: '1 / -1' }}>Fórmula económica<textarea rows={2} value={draft.formulaExpression} style={{ fontFamily: 'monospace' }} onFocus={() => setFocus({ field: 'formula' })} onChange={(e) => setDraft({ ...draft, formulaExpression: e.target.value })} /></label>
                <Multi label="Depende de los conceptos" options={configurable.map((c) => ({ id: c.code, label: `${c.code} — ${c.name}` }))} value={draft.dependsOn} onChange={(v) => setDraft({ ...draft, dependsOn: v })} />
                {!draft.segmentation && <label title="El motor aplica una sola vez DIAS_TRABAJADOS / 30 al monto teórico de la fórmula">
                  <span><input type="checkbox" checked={draft.proportional} onChange={(e) => setDraft({ ...draft, proportional: e.target.checked })} /> Proporcional a días trabajados</span>
                  <span className="hint">La fórmula define el monto teórico mensual; no use SUELDO_DEVENGADO, DIAS_TRABAJADOS ni el calculado de otro concepto proporcional (use CODIGO_TEORICO).</span>
                </label>}
                <label>Redondeo
                  <select value={draft.rounding} onChange={(e) => setDraft({ ...draft, rounding: e.target.value })}>
                    <option value="PESO">Al peso (0,5 sube)</option><option value="DECENA">A la decena</option><option value="CENTENA">A la centena</option><option value="NINGUNO">Sin redondeo adicional</option>
                  </select>
                </label>
                <label>Régimen de la versión
                  <select value={draft.laborRegimeId ?? ''} onChange={(e) => setDraft({ ...draft, laborRegimeId: e.target.value || null })}>
                    <option value="">Todos</option>{cat.regimes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <label>Empresa de la versión
                  <select value={draft.legalEntityId ?? ''} onChange={(e) => setDraft({ ...draft, legalEntityId: e.target.value || null })} title="Obligatoria para leer acumuladores locales (ACUM_LOC_…) de esa empresa">
                    <option value="">Todas</option>{cat.entities.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </label>
                <label>Vigente desde<input type="date" value={draft.effectiveFrom} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })} /></label>
                <label>Vigente hasta<input type="date" value={draft.effectiveTo ?? ''} onChange={(e) => setDraft({ ...draft, effectiveTo: e.target.value || null })} /></label>
                <label style={{ gridColumn: '1 / -1' }}>Observaciones<input value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
              </div>
              {validation && (
                validation.errors.length
                  ? <ul className="error">{validation.errors.map((e) => <li key={e}>{e}</li>)}</ul>
                  : <p className="hint">Definición válida. Variables: {validation.variables.join(', ') || '—'} · Funciones: {validation.functions.join(', ') || '—'}</p>
              )}
              <div className="row-actions">
                <button type="button" onClick={validate}>Validar</button>
                <button type="button" onClick={saveVersion} disabled={!draft.formulaExpression || !draft.effectiveFrom}>{editingVersion ? 'Guardar borrador' : 'Crear versión (borrador)'}</button>
                {editingVersion && <button type="button" onClick={() => { setEditingVersion(null); setDraft(emptyVersion()); }}>Cancelar</button>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
