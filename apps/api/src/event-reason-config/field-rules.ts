import { DATA_SOURCES, FIELD_DATA_TYPES, IMPUTATION_TARGETS, type FieldDataType } from './registry.js';

/** Reglas puras (sin BD) del motor: validación de configuración y de valores capturados. */

export const FIELD_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;

export interface FieldConfig {
  code: string;
  label: string;
  dataType: FieldDataType;
  sortOrder: number;
  visible: boolean;
  required: boolean;
  editable: boolean;
  showPrevious: boolean;
  captureNew: boolean;
  helpText?: string | null;
  dataSource?: string | null;
  impactsContract: boolean;
  imputationTarget?: string | null;
}

/** La variable documental se deriva del código estable: NEW_WORK_SCHEDULE → new_work_schedule. */
export function documentVariableFor(code: string): string {
  return code.toLowerCase();
}

/** Devuelve la lista de errores de configuración (vacía si es válida). */
export function validateFieldConfigs(fields: FieldConfig[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const f of fields) {
    const at = `Campo ${f.code || '(sin código)'}`;
    if (!FIELD_CODE_PATTERN.test(f.code)) errors.push(`${at}: el código debe usar MAYÚSCULAS, dígitos y "_" (2 a 40 caracteres)`);
    if (seen.has(f.code)) errors.push(`${at}: código duplicado`);
    seen.add(f.code);
    if (!f.label?.trim()) errors.push(`${at}: la etiqueta es obligatoria`);
    if (!(f.dataType in FIELD_DATA_TYPES)) errors.push(`${at}: tipo de dato no soportado`);
    if (!f.showPrevious && !f.captureNew) errors.push(`${at}: debe mostrar el valor anterior, capturar un nuevo valor o ambos`);
    if (f.required && !(f.captureNew && f.editable && f.visible)) {
      errors.push(`${at}: un campo obligatorio debe ser visible, editable y capturar nuevo valor`);
    }

    const needsSource = f.dataType === 'CATALOG' || f.dataType === 'ENTITY_REFERENCE';
    if (needsSource) {
      const source = f.dataSource ? DATA_SOURCES[f.dataSource] : undefined;
      if (!source) errors.push(`${at}: seleccione una fuente de datos controlada`);
      else if (source.kind !== f.dataType) errors.push(`${at}: la fuente ${f.dataSource} no es de tipo ${f.dataType}`);
    } else if (f.dataSource) {
      errors.push(`${at}: solo los campos de catálogo o entidad usan fuente de datos`);
    }

    if (f.impactsContract) {
      const target = f.imputationTarget ? IMPUTATION_TARGETS[f.imputationTarget] : undefined;
      if (!target) errors.push(`${at}: seleccione el atributo contractual que imputa`);
      else {
        if (!target.dataTypes.includes(f.dataType)) errors.push(`${at}: ${f.imputationTarget} requiere tipo ${target.dataTypes.join('/')}`);
        if (target.dataSource && target.dataSource !== f.dataSource) errors.push(`${at}: ${f.imputationTarget} requiere la fuente ${target.dataSource}`);
        if (!f.captureNew) errors.push(`${at}: un campo que imputa debe capturar nuevo valor`);
      }
    } else if (f.imputationTarget) {
      errors.push(`${at}: indique "impacta contrato" para usar un destino de imputación`);
    }
    if (f.showPrevious && !f.imputationTarget) {
      // Sin destino no hay un origen confiable para el valor anterior.
      errors.push(`${at}: "mostrar anterior" requiere un atributo contractual (destino de imputación) desde el cual leerlo`);
    }
  }
  return errors;
}

export type RawInput = string | number | boolean | null | undefined;

export interface NormalizedValue {
  value: string | null;
  /** Id a validar contra la fuente (CATALOG / ENTITY_REFERENCE). */
  referenceId: string | null;
}

function isBlank(v: RawInput): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Normaliza un valor según su tipo; lanza Error con mensaje comprensible si no corresponde. */
export function normalizeValue(field: Pick<FieldConfig, 'label' | 'dataType'>, raw: RawInput): NormalizedValue {
  const fail = (msg: string): never => {
    throw new Error(`${field.label}: ${msg}`);
  };
  if (isBlank(raw)) return { value: null, referenceId: null };
  const text = String(raw).trim();
  switch (field.dataType) {
    case 'TEXT':
      if (text.length > 300) fail('máximo 300 caracteres');
      return { value: text, referenceId: null };
    case 'LONG_TEXT':
      if (text.length > 4000) fail('máximo 4000 caracteres');
      return { value: text, referenceId: null };
    case 'INTEGER':
      if (!/^-?\d+$/.test(text)) fail('debe ser un número entero');
      return { value: String(Number(text)), referenceId: null };
    case 'DECIMAL': {
      const n = Number(text);
      if (!Number.isFinite(n)) fail('debe ser un número');
      return { value: String(n), referenceId: null };
    }
    case 'MONEY': {
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0) fail('debe ser un monto mayor o igual a 0');
      if (!/^\d+(\.\d{1,2})?$/.test(text)) fail('máximo 2 decimales');
      return { value: String(n), referenceId: null };
    }
    case 'PERCENTAGE': {
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0 || n > 100) fail('debe estar entre 0 y 100');
      return { value: String(n), referenceId: null };
    }
    case 'DATE': {
      const d = new Date(`${text}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text) {
        fail('fecha inválida (AAAA-MM-DD)');
      }
      return { value: text, referenceId: null };
    }
    case 'BOOLEAN':
      if (raw === true || text === 'true') return { value: 'true', referenceId: null };
      if (raw === false || text === 'false') return { value: 'false', referenceId: null };
      return fail('debe ser Sí o No');
    case 'CATALOG':
    case 'ENTITY_REFERENCE':
      return { value: text, referenceId: text };
    default:
      return fail('tipo de dato no soportado');
  }
}

/**
 * Valida los valores enviados contra los campos de la versión vigente.
 * Rechaza campos desconocidos, campos no editables/visibles/sin captura y
 * obligatorios vacíos. Las referencias se validan luego contra su fuente.
 */
export function validateSubmittedValues(
  fields: FieldConfig[],
  submitted: Record<string, RawInput> = {},
): { errors: string[]; values: Map<string, NormalizedValue> } {
  const errors: string[] = [];
  const values = new Map<string, NormalizedValue>();
  const byCode = new Map(fields.map((f) => [f.code, f]));

  for (const code of Object.keys(submitted)) {
    const field = byCode.get(code);
    if (!field) errors.push(`El campo ${code} no pertenece a la configuración vigente del motivo`);
    else if (!(field.visible && field.captureNew && field.editable) && !isBlank(submitted[code])) {
      errors.push(`${field.label}: es de solo lectura en esta configuración`);
    }
  }

  for (const field of fields) {
    if (!(field.visible && field.captureNew && field.editable)) continue;
    const raw = submitted[field.code];
    if (field.required && isBlank(raw)) {
      errors.push(`${field.label}: es obligatorio`);
      continue;
    }
    try {
      values.set(field.code, normalizeValue(field, raw));
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  return { errors, values };
}
