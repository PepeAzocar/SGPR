import { todayCivil } from '../common/time/time.js';
/**
 * MREG — Revisión de una contratación (pasos 3 y 4 del asistente) contra la configuración normativa del
 * régimen. Regla pura: no conoce la base de datos y no contiene parámetros legales escritos en el código;
 * todos los valores (jornada máxima, docencia de aula, niveles, modalidades, requisitos) llegan desde la
 * configuración con su fuente, vigencia y estado de validación. Una regla PENDIENTE_VALIDACION nunca
 * bloquea: se informa como advertencia.
 */
export type ReviewRule = {
  code: string; kind: string; valueMin: number | null; valueMax: number | null; categories: string[]; employerNatures: string[];
  validFrom: string | null; validTo: string | null; validationStatus: string; description: string; source: string;
};
export type ReviewModality = {
  code: string; name: string; employerNatures: string[]; requiresEndDate: boolean; requiresReplacement: boolean; causeOptions: string[];
  durationNote: string | null; staffingShareMaxPct: number | null; validationStatus: string; source: string | null;
  /** MREG-06: true si el tope de dotación no tiene excepción legal (bloquea). */
  staffingShareBlocking?: boolean;
};
export type ReviewField = { fieldCode: string; label: string; requirement: string };
export type ReviewRequirement = { code: string; label: string; kind: string; modalityCode: string | null; employerNatures: string[]; source: string };

/** Datos capturados en el asistente (borrador). Todo opcional: la revisión dice qué falta. */
export type HiringData = {
  contractTypeId?: string | null; staffCategoryId?: string | null; staffCategoryCode?: string | null;
  positionId?: string | null; costCenterId?: string | null; startDate?: string | null; endDate?: string | null;
  weeklyHours?: number | null; teachingHours?: number | null; baseSalary?: number | null;
  apsCategoryId?: string | null; apsCategoryCode?: string | null; level?: number | null; facilityId?: string | null;
  cause?: string | null; replacedName?: string | null; replacedContractId?: string | null; replacedEndDate?: string | null; absenceCause?: string | null;
  functionsDescription?: string | null; establishment?: string | null; schedule?: string | null; teachingLevel?: string | null;
  requirementChecks?: Record<string, boolean>;
};

export type ReviewInput = {
  profile: { code: string; name: string; hiringStatus: string; blockedMessage: string | null; employerNatures: string[] };
  employerNature: string | null;
  modality: ReviewModality | null;
  modalitiesForEmployer: number;
  rules: ReviewRule[];
  fields: ReviewField[];
  requirements: ReviewRequirement[];
  data: HiringData;
  /** MREG-06: dotación vigente a la fecha de inicio y horas ya contratadas en la misma modalidad (null: no registrada). */
  staffing?: { totalHours: number; usedHours: number; reference: string } | null;
};

/** Nivel de cada hallazgo de la revisión. */
export type FindingLevel = 'REGLA_VERIFICADA' | 'REGLA_PENDIENTE_VALIDACION' | 'REQUISITO_OBLIGATORIO' | 'REQUISITO_CONDICIONAL' | 'ADVERTENCIA';
export type Finding = { level: FindingLevel; text: string; blocking: boolean };

export type ReviewResult = {
  /** OPERATIVA | EN_PREPARACION */
  regimeStatus: 'OPERATIVA' | 'EN_PREPARACION';
  /** REGISTRO_INCOMPLETO mientras haya errores o requisitos pendientes. */
  recordStatus: 'REGISTRO_COMPLETO' | 'REGISTRO_INCOMPLETO';
  errors: string[];
  warnings: string[];
  missingFields: string[];
  pendingRequirements: Array<{ code: string; label: string; kind: string; source: string; conditional: boolean }>;
  /** Campos cuya exigencia aún no está definida normativamente (configuración pendiente). */
  pendingConfiguration: string[];
  /** Hallazgos clasificados: los bloqueantes impiden formalizar; ninguno impide guardar el borrador. */
  findings: Finding[];
  formalizable: boolean;
};

/** Dato del borrador que satisface cada campo configurado como obligatorio. */
const FIELD_DATA: Record<string, keyof HiringData> = {
  CATEGORIA: 'staffCategoryId', FUNCION_DOCENTE: 'staffCategoryId', CATEGORIA_FUNCIONAL: 'staffCategoryId',
  MODALIDAD: 'contractTypeId', CARGO_POSICION: 'positionId', CENTRO_COSTO: 'costCenterId', JORNADA: 'weeklyHours',
  FECHA_INICIO: 'startDate', REMUNERACION_BASE: 'baseSalary', CATEGORIA_FUNCIONARIA: 'apsCategoryId', NIVEL: 'level',
  ESTABLECIMIENTO_SALUD: 'facilityId', DESCRIPCION_FUNCIONES: 'functionsDescription', ESTABLECIMIENTOS: 'establishment',
  HORARIO_JORNADA: 'schedule',
};
/** Campos resueltos por la clasificación o derivados (no se capturan en el formulario). */
const DERIVED = new Set(['EMPLEADOR', 'REGIMEN', 'PERSONA', 'FECHA_EFECTIVA', 'INSTRUMENTO', 'NORMATIVA_APLICABLE', 'MOTIVO', 'ESTABLECIMIENTO']);

const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (typeof v === 'number' && Number.isNaN(v));
const inForce = (r: { validFrom: string | null; validTo: string | null }, day: string) => (!r.validFrom || r.validFrom <= day) && (!r.validTo || r.validTo >= day);
const applies = (natures: string[], nature: string | null) => !natures.length || (!!nature && natures.includes(nature));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function reviewHiring(i: ReviewInput): ReviewResult {
  const errors: string[] = [], warnings: string[] = [], missingFields: string[] = [], pendingConfiguration: string[] = [];
  const findings: Finding[] = [];
  const d = i.data, nature = i.employerNature;
  const block = (text: string, level: FindingLevel = 'REGLA_VERIFICADA') => { errors.push(text); findings.push({ level, text, blocking: true }); };
  const info = (text: string, level: FindingLevel = 'ADVERTENCIA') => { warnings.push(text); findings.push({ level, text, blocking: false }); };
  const add = (verified: boolean, msg: string) => (verified ? block(msg) : info(`${msg} (regla pendiente de validación jurídica)`, 'REGLA_PENDIENTE_VALIDACION'));

  // Normativa aplicable según la naturaleza jurídica del empleador.
  if (i.profile.employerNatures.length) {
    if (!nature) block('Informe la naturaleza jurídica del empleador: determina la normativa aplicable y las modalidades permitidas');
    else if (!i.profile.employerNatures.includes(nature)) block(`${i.profile.name} no se aplica a un empleador de naturaleza ${nature}`);
  }

  // Modalidad (calidad) de vinculación.
  const m = i.modality;
  if (!m) block(i.modalitiesForEmployer ? 'Seleccione la modalidad de vinculación' : 'No hay modalidades configuradas para este régimen y empleador');
  else {
    if (!applies(m.employerNatures, nature)) block(`La modalidad ${m.name} no corresponde a un empleador de naturaleza ${nature ?? 'no informada'}${m.source ? ` (${m.source})` : ''}`);
    if (m.validationStatus !== 'VERIFICADO_TEXTO') info(`Modalidad ${m.name}: pendiente de validación jurídica`, 'REGLA_PENDIENTE_VALIDACION');
    if (m.requiresEndDate && empty(d.endDate)) block(`${m.name}: indique la fecha de término${m.source ? ` (${m.source})` : ''}`);
    if (m.requiresReplacement) {
      if (empty(d.replacedName) && empty(d.replacedContractId)) block(`${m.name}: indique la persona reemplazada${m.source ? ` (${m.source})` : ''}`);
      if (empty(d.absenceCause)) block(`${m.name}: indique la causa de la ausencia del reemplazado`);
      else if (m.causeOptions.length && !m.causeOptions.includes(d.absenceCause!)) block(`${m.name}: la causa debe ser ${m.causeOptions.join(', ')}`);
      if (d.replacedEndDate && d.endDate && d.endDate > d.replacedEndDate && i.profile.code === 'APS') block(`${m.name}: no puede exceder la vigencia del contrato del reemplazado (${d.replacedEndDate})`);
    } else if (m.causeOptions.length) {
      if (empty(d.cause)) block(`${m.name}: indique la causal (${m.causeOptions.join(', ')})`);
      else if (!m.causeOptions.includes(d.cause!)) block(`${m.name}: causal no permitida; opciones: ${m.causeOptions.join(', ')}`);
    }
    if (m.staffingShareMaxPct !== null) {
      const st = i.staffing;
      if (!st) info(`${m.name}: registre la dotación vigente del empleador para verificar el tope de ${m.staffingShareMaxPct}% de sus horas${m.source ? ` (${m.source})` : ''}`);
      else {
        const share = ((st.usedHours + (d.weeklyHours ?? 0)) / st.totalHours) * 100;
        const text = `${m.name}: ${st.usedHours + (d.weeklyHours ?? 0)} de ${st.totalHours} horas de la dotación (${share.toFixed(1)}%) exceden el tope de ${m.staffingShareMaxPct}% (dotación: ${st.reference})`;
        if (share > m.staffingShareMaxPct) {
          if (m.staffingShareBlocking) block(text);
          else info(`${text}; la ley admite excepciones: acredite la excepción para continuar`);
        }
      }
    }
    if (m.durationNote && m.requiresEndDate && d.startDate && d.endDate && daysBetween(d.startDate, d.endDate) > 366) info(`${m.name}: la duración supera un año; revise el límite: ${m.durationNote}`);
  }

  // Fechas.
  if (d.startDate && d.endDate && d.endDate < d.startDate) block('La fecha de término no puede ser anterior a la de inicio');
  const day = d.startDate ?? todayCivil();

  // Parámetros legales vigentes a la fecha de inicio.
  const hours = d.weeklyHours ?? null;
  const category = d.apsCategoryCode ?? null;
  for (const r0 of i.rules.filter((x) => inForce(x, day) && applies(x.employerNatures, nature))) {
    const r = { ...r0, description: r0.description.replace(/\s*\([^)]*\)\.?$|\.$/, '') };
    const verified = r.validationStatus === 'VERIFICADO_TEXTO';
    if (r.kind === 'MAX_WEEKLY_HOURS' && hours !== null && r.valueMax !== null && hours > r.valueMax) add(verified, `${r.description}: ${hours} horas exceden ${r.valueMax} (${r.source})`);
    if (r.kind === 'MIN_PART_TIME_HOURS' && hours !== null && r.valueMin !== null && (!r.categories.length || (category && r.categories.includes(category))) && hours < r.valueMin) {
      add(verified, `${r.description}: ${hours} horas son menos de ${r.valueMin} (${r.source})`);
    }
    if (r.kind === 'MAX_TEACHING_HOURS_PER_44' && d.teachingHours != null && hours !== null && r.valueMax !== null) {
      const max = Math.round(hours * r.valueMax / 44 * 100) / 100;
      if (d.teachingHours > max) add(verified, `${r.description}: con ${hours} horas la docencia de aula máxima es ${max} (${r.source})`);
      if (d.teachingHours > hours) block('Las horas de docencia de aula no pueden exceder la jornada');
    }
    if (r.kind === 'LEVEL_RANGE' && d.level != null && ((r.valueMin !== null && d.level < r.valueMin) || (r.valueMax !== null && d.level > r.valueMax))) {
      add(verified, `${r.description}: el nivel ${d.level} está fuera del rango ${r.valueMin}–${r.valueMax} (${r.source})`);
    }
  }

  // Campos configurados.
  for (const f of i.fields) {
    if (f.requirement === 'POR_DEFINIR') { pendingConfiguration.push(f.label); continue; }
    if (f.requirement !== 'OBLIGATORIO' || DERIVED.has(f.fieldCode)) continue;
    const key = FIELD_DATA[f.fieldCode];
    // Un mismo dato (p. ej., estamento = función docente) se informa una sola vez, con la etiqueta específica.
    if (key && empty(d[key]) && !(f.fieldCode === 'CATEGORIA' && i.fields.some((x) => x.fieldCode !== 'CATEGORIA' && FIELD_DATA[x.fieldCode] === 'staffCategoryId'))) missingFields.push(f.label);
  }
  if (missingFields.length) block(`Faltan datos obligatorios: ${[...new Set(missingFields)].join(', ')}`, 'REQUISITO_OBLIGATORIO');

  // Requisitos de ingreso y documentación.
  const pendingRequirements = i.requirements
    .filter((q) => (!q.modalityCode || q.modalityCode === m?.code) && applies(q.employerNatures, nature) && !d.requirementChecks?.[q.code])
    .map((q) => ({ code: q.code, label: q.label, kind: q.kind, source: q.source, conditional: !!q.modalityCode || q.employerNatures.length > 0 }));
  for (const q of pendingRequirements) findings.push({ level: q.conditional ? 'REQUISITO_CONDICIONAL' : 'REQUISITO_OBLIGATORIO', text: `${q.label} (${q.source})`, blocking: true });

  const operative = i.profile.hiringStatus === 'OPERATIVO';
  const complete = !errors.length && !pendingRequirements.length;
  return {
    regimeStatus: operative ? 'OPERATIVA' : 'EN_PREPARACION',
    recordStatus: complete ? 'REGISTRO_COMPLETO' : 'REGISTRO_INCOMPLETO',
    errors, warnings, missingFields, pendingRequirements, pendingConfiguration, findings,
    formalizable: operative && complete,
  };
}
