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
};

export type ReviewResult = {
  /** OPERATIVA | EN_PREPARACION */
  regimeStatus: 'OPERATIVA' | 'EN_PREPARACION';
  /** REGISTRO_INCOMPLETO mientras haya errores o requisitos pendientes. */
  recordStatus: 'REGISTRO_COMPLETO' | 'REGISTRO_INCOMPLETO';
  errors: string[];
  warnings: string[];
  missingFields: string[];
  pendingRequirements: Array<{ code: string; label: string; kind: string; source: string }>;
  /** Campos cuya exigencia aún no está definida normativamente (configuración pendiente). */
  pendingConfiguration: string[];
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
  const d = i.data, nature = i.employerNature;
  const add = (verified: boolean, msg: string) => (verified ? errors : warnings).push(verified ? msg : `${msg} (regla pendiente de validación jurídica)`);

  // Normativa aplicable según la naturaleza jurídica del empleador.
  if (i.profile.employerNatures.length) {
    if (!nature) errors.push('Informe la naturaleza jurídica del empleador: determina la normativa aplicable y las modalidades permitidas');
    else if (!i.profile.employerNatures.includes(nature)) errors.push(`${i.profile.name} no se aplica a un empleador de naturaleza ${nature}`);
  }

  // Modalidad (calidad) de vinculación.
  const m = i.modality;
  if (!m) errors.push(i.modalitiesForEmployer ? 'Seleccione la modalidad de vinculación' : 'No hay modalidades configuradas para este régimen y empleador');
  else {
    if (!applies(m.employerNatures, nature)) errors.push(`La modalidad ${m.name} no corresponde a un empleador de naturaleza ${nature ?? 'no informada'}${m.source ? ` (${m.source})` : ''}`);
    if (m.validationStatus !== 'VERIFICADO_TEXTO') warnings.push(`Modalidad ${m.name}: pendiente de validación jurídica`);
    if (m.requiresEndDate && empty(d.endDate)) errors.push(`${m.name}: indique la fecha de término${m.source ? ` (${m.source})` : ''}`);
    if (m.requiresReplacement) {
      if (empty(d.replacedName) && empty(d.replacedContractId)) errors.push(`${m.name}: indique la persona reemplazada${m.source ? ` (${m.source})` : ''}`);
      if (empty(d.absenceCause)) errors.push(`${m.name}: indique la causa de la ausencia del reemplazado`);
      else if (m.causeOptions.length && !m.causeOptions.includes(d.absenceCause!)) errors.push(`${m.name}: la causa debe ser ${m.causeOptions.join(', ')}`);
      if (d.replacedEndDate && d.endDate && d.endDate > d.replacedEndDate && i.profile.code === 'APS') errors.push(`${m.name}: no puede exceder la vigencia del contrato del reemplazado (${d.replacedEndDate})`);
    } else if (m.causeOptions.length) {
      if (empty(d.cause)) errors.push(`${m.name}: indique la causal (${m.causeOptions.join(', ')})`);
      else if (!m.causeOptions.includes(d.cause!)) errors.push(`${m.name}: causal no permitida; opciones: ${m.causeOptions.join(', ')}`);
    }
    if (m.staffingShareMaxPct !== null) warnings.push(`${m.name}: verifique el tope de ${m.staffingShareMaxPct}% de las horas de la dotación (GPR no dispone aún del dato de dotación)`);
    if (m.durationNote && m.requiresEndDate && d.startDate && d.endDate && daysBetween(d.startDate, d.endDate) > 366) warnings.push(`${m.name}: la duración supera un año; revise el límite: ${m.durationNote}`);
  }

  // Fechas.
  if (d.startDate && d.endDate && d.endDate < d.startDate) errors.push('La fecha de término no puede ser anterior a la de inicio');
  const day = d.startDate ?? new Date().toISOString().slice(0, 10);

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
      if (d.teachingHours > hours) errors.push('Las horas de docencia de aula no pueden exceder la jornada');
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
  if (missingFields.length) errors.push(`Faltan datos obligatorios: ${[...new Set(missingFields)].join(', ')}`);

  // Requisitos de ingreso y documentación.
  const pendingRequirements = i.requirements
    .filter((q) => (!q.modalityCode || q.modalityCode === m?.code) && applies(q.employerNatures, nature) && !d.requirementChecks?.[q.code])
    .map((q) => ({ code: q.code, label: q.label, kind: q.kind, source: q.source }));

  const operative = i.profile.hiringStatus === 'OPERATIVO';
  const complete = !errors.length && !pendingRequirements.length;
  return {
    regimeStatus: operative ? 'OPERATIVA' : 'EN_PREPARACION',
    recordStatus: complete ? 'REGISTRO_COMPLETO' : 'REGISTRO_INCOMPLETO',
    errors, warnings, missingFields, pendingRequirements, pendingConfiguration,
    formalizable: operative && complete,
  };
}
