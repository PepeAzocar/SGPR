/**
 * Catálogo de parámetros legales y económicos (D11), controlado por la aplicación.
 *
 * Solo los códigos definidos aquí pueden tener valores en LegalParameter: así un
 * algoritmo nunca consulta un parámetro inexistente y el mantenedor no admite
 * códigos libres. Agregar un parámetro es un cambio de código revisado; los
 * VALORES se registran, versionan y aprueban en el mantenedor, con su fuente.
 */
export type LegalParameterUnit = 'CLP' | 'UF' | 'UTM' | 'PCT' | 'IMM' | 'INDICE';
export type LegalParameterValueType = 'NUMBER' | 'TABLE';
export type LegalParameterScope = 'GLOBAL' | 'AFP' | 'LEGAL_ENTITY';
export type Periodicity = 'DAILY' | 'MONTHLY' | 'RANGE';
/**
 * Naturaleza de la vigencia (cómo cambia legalmente el valor):
 *  PERIODICO   A. valor por día o mes (UF, UTM, IPC): se registra cada período.
 *  PROLONGADO  B. tasa o regla que rige hasta que una norma la cambie (SIS, AFP, AFC, salud, Ley 16.744,
 *              tabla normativa del IUSC): se registra UNA vez, vigencia abierta.
 *  ANUAL       C. valor reajustado anualmente o por resolución (topes imponibles, IMM): vigencia abierta,
 *              con aviso de revisión anual; nunca vence por sí solo.
 *  GRADUAL     D. valor con escalones legales programados (Ley 21.735): cada escalón es una versión
 *              futura que cierra la anterior al aprobarse.
 */
export type ParameterNature = 'PERIODICO' | 'PROLONGADO' | 'ANUAL' | 'GRADUAL';

export const NATURE_LABELS: Record<ParameterNature, string> = {
  PERIODICO: 'Periódico (diario o mensual)',
  PROLONGADO: 'Vigencia prolongada (hasta cambio normativo)',
  ANUAL: 'Anual o sujeto a resolución',
  GRADUAL: 'Gradualidad programada',
};

export interface LegalParameterDefinition {
  code: string;
  name: string;
  category: string;
  unit: LegalParameterUnit;
  periodicity: Periodicity;
  valueType: LegalParameterValueType;
  scope: LegalParameterScope;
  /** Decimales máximos admitidos para el valor. */
  decimals: number;
  /** Cota superior razonable (validación de digitación, no regla legal). */
  max?: number;
  /** Organismo que publica el valor oficial. */
  officialSource: string;
  /** Referencia normativa referencial del parámetro; la cita verificada se registra en cada versión. */
  legalBasisHint: string;
  description: string;
  /**
   * Indicadores que solo requieren valor y fecha: la fuente oficial se asigna sola al
   * registrar la versión ({year} = año de la vigencia), con la misma convención de las
   * versiones ya aprobadas.
   */
  autoSource?: { name: string; url: string };
  /**
   * RATE: valor utilizable por los algoritmos.
   * CONTROL_TOTAL: total de control; no se usa en cálculos (se calculan sus
   *   componentes) y se valida contra la suma de ellos.
   * DEPRECATED: código obsoleto; no admite versiones nuevas ni se usa en cálculos.
   */
  role?: 'RATE' | 'CONTROL_TOTAL' | 'DEPRECATED';
  /** Naturaleza de la vigencia (se deriva si no se indica: DAILY/MONTHLY = PERIODICO; RANGE = PROLONGADO). */
  nature?: ParameterNature;
  /** ANUAL: meses desde el inicio de la versión vigente tras los cuales se avisa revisar el reajuste. */
  reviewAfterMonths?: number;
}

export const CATEGORY_LABELS: Record<string, string> = {
  INDICADORES: 'Indicadores económicos',
  IMPUESTOS: 'Impuestos',
  INGRESO_MINIMO: 'Ingreso mínimo mensual',
  TOPES: 'Topes imponibles',
  AFP: 'Cotización AFP',
  EMPLEADOR_PENSIONES: 'SIS y cotización de cargo del empleador',
  CESANTIA: 'Seguro de Cesantía (AFC)',
  SALUD: 'Salud',
  APV: 'Ahorro Previsional Voluntario',
  IMPUESTO_UNICO: 'Impuesto Único de Segunda Categoría',
  GRATIFICACION: 'Gratificación legal',
  ACCIDENTES: 'Seguro de accidentes del trabajo (Ley 16.744)',
  ASIGNACION_FAMILIAR: 'Asignación familiar (tramos)',
  APS_CARRERA: 'Atención Primaria de Salud (Ley 19.378): carrera y remuneraciones',
};

const pct = (code: string, name: string, category: string, officialSource: string, legalBasis: string, description: string, scope: LegalParameterScope = 'GLOBAL'): LegalParameterDefinition => ({
  code, name, category, unit: 'PCT', periodicity: 'RANGE', valueType: 'NUMBER', scope, decimals: 4, max: 100, officialSource, legalBasisHint: legalBasis, description,
});


/** APS-01: parámetros de la carrera funcionaria APS (Ley 19.378 y DS 1.889/1995). Los valores se aprueban en el mantenedor. */
const apsIdx = (code: string, name: string, article: string, description: string, max = 10000): LegalParameterDefinition => ({
  code, name, category: 'APS_CARRERA', unit: 'INDICE', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 4, max,
  officialSource: 'Decreto 1.889 de 1995 (Ministerio de Salud), LeyChile', legalBasisHint: `DS 1.889/1995, art. ${article}`, description,
});
const apsSbmn = (cat: string): LegalParameterDefinition => ({
  code: `APS_SBMN_${cat}`, name: `Sueldo Base Mínimo Nacional APS — categoría ${cat} (44 horas)`, category: 'APS_CARRERA', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
  officialSource: 'Ley de reajuste del sector público / Ministerio de Salud', legalBasisHint: 'Ley 19.378, arts. 23 a) y 24', description: `Mínimo legal del sueldo base de la categoría ${cat} para 44 horas semanales; proporcional a la jornada (art. 24).`, nature: 'ANUAL', reviewAfterMonths: 12,
});
export const APS_LEGAL_PARAMETERS: readonly LegalParameterDefinition[] = [
  apsIdx('APS_CAP_DUR_MENOS_16H', 'Capacitación APS — puntaje por duración: menos de 16 horas', '51', 'Puntaje base de una actividad de menos de 16 horas pedagógicas (16 horas exactas no tienen tramo: PVJ-04).'),
  apsIdx('APS_CAP_DUR_17_24H', 'Capacitación APS — puntaje por duración: entre 17 y 24 horas', '51', 'Puntaje base de una actividad de 17 a 24 horas pedagógicas.'),
  apsIdx('APS_CAP_DUR_25_32H', 'Capacitación APS — puntaje por duración: entre 25 y 32 horas', '51', 'Puntaje base de una actividad de 25 a 32 horas pedagógicas.'),
  apsIdx('APS_CAP_DUR_33_40H', 'Capacitación APS — puntaje por duración: entre 33 y 40 horas', '51', 'Puntaje base de una actividad de 33 a 40 horas pedagógicas.'),
  apsIdx('APS_CAP_DUR_41_79H', 'Capacitación APS — puntaje por duración: entre 41 y 79 horas', '51', 'Puntaje base de una actividad de 41 a 79 horas pedagógicas.'),
  apsIdx('APS_CAP_DUR_80H_MAS', 'Capacitación APS — puntaje por duración: 80 horas o más', '51', 'Puntaje base de una actividad de 80 o más horas pedagógicas.'),
  apsIdx('APS_CAP_EVAL_MINIMA', 'Capacitación APS — factor de evaluación mínima', '52', 'Factor de la evaluación mínima (la conversión desde la nota está pendiente: PVJ-05).', 1),
  apsIdx('APS_CAP_EVAL_MEDIA', 'Capacitación APS — factor de evaluación media', '52', 'Factor de la evaluación media.', 1),
  apsIdx('APS_CAP_EVAL_MAXIMA', 'Capacitación APS — factor de evaluación máxima', '52', 'Factor de la evaluación máxima.', 1),
  apsIdx('APS_CAP_TEC_BAJO', 'Capacitación APS — factor de nivel técnico bajo', '53', 'Factor del nivel técnico bajo.', 2),
  apsIdx('APS_CAP_TEC_MEDIO', 'Capacitación APS — factor de nivel técnico medio', '53', 'Factor del nivel técnico medio.', 2),
  apsIdx('APS_CAP_TEC_ALTO', 'Capacitación APS — factor de nivel técnico alto', '53', 'Factor del nivel técnico alto.', 2),
  apsIdx('APS_CAP_TOPE_ANUAL', 'Capacitación APS — tope anual de puntaje computable', '54', 'Tope anual; el excedente se traslada al año siguiente (Ord. DT 6003/381 y 304/2025).'),
  apsIdx('APS_CAP_TOPE_CARRERA', 'Capacitación APS — tope de puntaje de capacitación en la carrera', '54', 'Tope de la carrera para el puntaje de capacitación.'),
  { code: 'APS_ASIG_ATENCION_PRIMARIA_PCT', name: 'Asignación de Atención Primaria Municipal — porcentaje sobre el sueldo base', category: 'APS_CARRERA', unit: 'PCT', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 4, max: 100,
    officialSource: 'Ley 19.378, LeyChile', legalBasisHint: 'Ley 19.378, art. 25', description: 'Porcentaje de la Asignación de Atención Primaria Municipal sobre el sueldo base del art. 23 a) (100%).' },
  ...['A', 'B', 'C', 'D', 'E', 'F'].map(apsSbmn),
  // Decisiones PENDIENTES (sin valores cargados): se registran y aprueban solo cuando exista el criterio jurídico o el acto de la entidad.
  apsIdx('APS_CAP_DUR_16H', 'Capacitación APS — puntaje para exactamente 16 horas (criterio jurídico)', '51', 'PVJ-04: el art. 51 no tiene tramo para 16 horas exactas; solo con pronunciamiento formal.'),
  apsIdx('APS_CAP_COMBINACION_PRODUCTO', 'Capacitación APS — combinar duración × evaluación × nivel técnico (1 = validado)', '50 a 53', 'PVJ-06: forma de combinar los factores; 1 cuando el producto esté validado jurídicamente.', 1),
  apsIdx('APS_CAP_ARRASTRE_SUCESIVO', 'Capacitación APS — traslado sucesivo del excedente (1 = procede)', '54', 'PVJ-07 b: si el excedente trasladado puede volver a trasladarse.', 1),
  { ...apsIdx('APS_JORNADA_PROPORCIONAL_44', 'Sueldo base APS de escala proporcional a la jornada sobre 44 horas (1 = validado)', '—', 'PVJ-21: el art. 24 de la Ley 19.378 establece la proporcionalidad solo para el SBMN; 1 cuando exista criterio jurídico validado para el sueldo base de escala.', 1),
    officialSource: 'Ley 19.378 / criterio jurídico validado', legalBasisHint: 'Ley 19.378, art. 24 (PVJ-21)' },
  { ...apsIdx('APS_CAP_NOTA_APROBACION', 'Capacitación APS — nota mínima de aprobación (entidad)', '52', 'D-05 / PVJ-05: nota desde la cual la evaluación se considera aprobada.', 7), scope: 'LEGAL_ENTITY' },
  { ...apsIdx('APS_CAP_NOTA_MEDIA_DESDE', 'Capacitación APS — nota desde la cual la evaluación es media (entidad)', '52', 'D-05 / PVJ-05: conversión de la nota al nivel de evaluación.', 7), scope: 'LEGAL_ENTITY' },
  { ...apsIdx('APS_CAP_NOTA_MAXIMA_DESDE', 'Capacitación APS — nota desde la cual la evaluación es máxima (entidad)', '52', 'D-05 / PVJ-05: conversión de la nota al nivel de evaluación.', 7), scope: 'LEGAL_ENTITY' },
];

export const LEGAL_PARAMETER_CATALOG: readonly LegalParameterDefinition[] = [
  // --- Indicadores económicos ---
  { code: 'UF', name: 'Unidad de Fomento', category: 'INDICADORES', unit: 'CLP', periodicity: 'DAILY', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2,
    officialSource: 'Banco Central de Chile (publicada también por el SII)', legalBasisHint: 'Ley 18.840 (Orgánica Constitucional del Banco Central)', description: 'Valor diario de la UF en pesos.',
    autoSource: { name: 'SII — Valores y fechas: Unidad de Fomento {year}', url: 'https://www.sii.cl/valores_y_fechas/uf/uf{year}.htm' } },
  { code: 'UTM', name: 'Unidad Tributaria Mensual', category: 'INDICADORES', unit: 'CLP', periodicity: 'MONTHLY', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Servicio de Impuestos Internos', legalBasisHint: 'Código Tributario', description: 'Valor mensual de la UTM en pesos.',
    autoSource: { name: 'SII — Valores y fechas: UTM {year}', url: 'https://www.sii.cl/valores_y_fechas/utm/utm{year}.htm' } },
  { code: 'IPC_INDICE_GENERAL', name: 'Índice de Precios al Consumidor (índice general)', category: 'INDICADORES', unit: 'INDICE', periodicity: 'MONTHLY', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2, max: 100000,
    officialSource: 'Instituto Nacional de Estadísticas (INE)', legalBasisHint: 'DFL 44 de 1978, art. 8 (límite del subsidio maternal)', description: 'Índice mensual oficial del IPC; su variación reajusta el límite del subsidio maternal.' },
  // --- Ingreso mínimo mensual ---
  { code: 'IMM_GENERAL', name: 'Ingreso mínimo mensual (mayores de 18 y hasta 65 años)', category: 'INGRESO_MINIMO', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Ley de reajuste (Diario Oficial) / Dirección del Trabajo', legalBasisHint: 'Ley 21.830, art. 1', description: 'Monto general del ingreso mínimo mensual.' },
  { code: 'IMM_MENORES_MAYORES', name: 'Ingreso mínimo mensual (menores de 18 y mayores de 65 años)', category: 'INGRESO_MINIMO', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Ley de reajuste (Diario Oficial) / Dirección del Trabajo', legalBasisHint: 'Ley 21.830, art. 2', description: 'Ingreso mínimo para menores de 18 y mayores de 65 años.' },
  { code: 'IMM_NO_REMUNERACIONAL', name: 'Ingreso mínimo para fines no remuneracionales', category: 'INGRESO_MINIMO', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Ley de reajuste (Diario Oficial) / Dirección del Trabajo', legalBasisHint: 'Ley 21.830, art. 3', description: 'Ingreso mínimo para efectos no remuneracionales.' },
  // --- Topes imponibles ---
  { code: 'TOPE_IMPONIBLE_AFP_SALUD_UF', name: 'Tope imponible mensual AFP, salud y accidentes del trabajo', category: 'TOPES', unit: 'UF', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 1, max: 1000,
    officialSource: 'Superintendencia de Pensiones', legalBasisHint: 'DL 3.500, art. 16', description: 'Tope mensual de la remuneración imponible, reajustado anualmente.' },
  { code: 'TOPE_IMPONIBLE_AFC_UF', name: 'Tope imponible mensual Seguro de Cesantía', category: 'TOPES', unit: 'UF', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 1, max: 1000,
    officialSource: 'Superintendencia de Pensiones', legalBasisHint: 'Ley 19.728', description: 'Tope mensual imponible del Seguro de Cesantía, reajustado anualmente.' },
  // --- AFP ---
  pct('RETENCION_HONORARIOS', 'Retención de boletas de honorarios', 'IMPUESTOS', 'Servicio de Impuestos Internos', 'Ley sobre Impuesto a la Renta: la tasa y su gradualidad se registran con su fuente', 'Porcentaje retenido del monto bruto de la boleta de honorarios. Rige según la fecha de emisión.'),
  pct('AFP_COTIZACION_OBLIGATORIA_PCT', 'Cotización obligatoria AFP', 'AFP', 'Superintendencia de Pensiones', 'DL 3.500, art. 17', 'Porcentaje de la remuneración imponible destinado a la cuenta individual.'),
  pct('AFP_COMISION_PCT', 'Comisión de la AFP por depósito de cotizaciones', 'AFP', 'Superintendencia de Pensiones', 'DL 3.500, art. 29', 'Comisión de cargo del trabajador, por AFP.', 'AFP'),
  // --- SIS y cotización de cargo del empleador (Ley 21.735) ---
  pct('SIS_TASA_PCT', 'Tasa del Seguro de Invalidez y Sobrevivencia', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'DL 3.500, art. 59; Ley 21.735',
    'Prima del SIS de cargo del empleador (vigencia por períodos fijados por oficio de la SP). Desde 08-2026 es un COMPONENTE de la cotización de cargo del empleador (Seguro Social, recaudación IPS → FAPP): se aplica una sola vez, nunca además del total.'),
  { ...pct('APORTE_EMPLEADOR_21735_TOTAL_PCT', 'Cotización de cargo del empleador — total (control)', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'Ley 21.735',
    'Total de control de la cotización de cargo del empleador. No se aplica en cálculos: se aplican sus componentes (cuenta individual, SIS, CEV y Rentabilidad Protegida), cuya suma debe igualarlo.'), role: 'CONTROL_TOTAL' },
  pct('APORTE_EMPLEADOR_21735_CCI_PCT', 'Cotización de cargo del empleador — cuenta individual', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'Ley 21.735', 'Fracción destinada a la cuenta de capitalización individual.'),
  { ...pct('APORTE_EMPLEADOR_21735_SIS_CEV_PCT', 'Cotización de cargo del empleador — SIS y CEV (obsoleto)', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'Ley 21.735',
    'Agregado SIS + CEV. Obsoleto: duplicaba SIS_TASA_PCT. Se reemplaza por SIS_TASA_PCT y APORTE_EMPLEADOR_21735_CEV_PCT.'), role: 'DEPRECATED' },
  pct('APORTE_EMPLEADOR_21735_CEV_PCT', 'Cotización de cargo del empleador — Compensación por Expectativa de Vida', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'Ley 21.735',
    'Fracción del Seguro Social que financia la Compensación por Diferencias de Expectativa de Vida (CEV).'),
  pct('APORTE_EMPLEADOR_21735_CRP_PCT', 'Cotización de cargo del empleador — Rentabilidad Protegida', 'EMPLEADOR_PENSIONES', 'Superintendencia de Pensiones', 'Ley 21.735', 'Fracción destinada a la Cotización con Rentabilidad Protegida.'),
  // --- Seguro de Cesantía ---
  pct('AFC_TRABAJADOR_INDEFINIDO_PCT', 'AFC trabajador — contrato indefinido', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización de cargo del trabajador con contrato indefinido.'),
  pct('AFC_EMPLEADOR_INDEFINIDO_PCT', 'AFC empleador — contrato indefinido', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización de cargo del empleador con contrato indefinido.'),
  pct('AFC_TRABAJADOR_PLAZO_FIJO_PCT', 'AFC trabajador — plazo fijo, obra o faena', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización de cargo del trabajador con contrato a plazo, obra o faena.'),
  pct('AFC_EMPLEADOR_PLAZO_FIJO_PCT', 'AFC empleador — plazo fijo, obra o faena', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización de cargo del empleador con contrato a plazo, obra o faena.'),
  pct('AFC_TRABAJADOR_INDEFINIDO_11_ANIOS_PCT', 'AFC trabajador — indefinido con 11 o más años', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización del trabajador tras 11 años de cotizaciones en la misma empresa.'),
  pct('AFC_EMPLEADOR_INDEFINIDO_FCS_PCT', 'AFC empleador — indefinido: parte al Fondo de Cesantía Solidario', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Parte de la cotización del empleador (contrato indefinido) destinada al Fondo de Cesantía Solidario; el resto va a la Cuenta Individual.'),
  pct('AFC_EMPLEADOR_PLAZO_FIJO_FCS_PCT', 'AFC empleador — plazo fijo, obra o faena: parte al Fondo de Cesantía Solidario', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Parte de la cotización del empleador (plazo, obra o faena) destinada al Fondo de Cesantía Solidario; el resto va a la Cuenta Individual.'),
  pct('AFC_EMPLEADOR_INDEFINIDO_11_ANIOS_PCT', 'AFC empleador — indefinido con 11 o más años', 'CESANTIA', 'Superintendencia de Pensiones / AFC', 'Ley 19.728', 'Cotización del empleador tras 11 años de cotizaciones del trabajador.'),
  // --- Salud ---
  pct('SALUD_COTIZACION_PCT', 'Cotización legal de salud', 'SALUD', 'Superintendencia de Salud', 'DFL N°1 de 2005 (Salud)', 'Cotización obligatoria de salud sobre la remuneración imponible.'),
  // --- APV ---
  { code: 'APV_B_TOPE_MENSUAL_UF', name: 'APV régimen B — tope mensual de rebaja de la base del IUSC', category: 'APV', unit: 'UF', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2, max: 10000,
    officialSource: 'Servicio de Impuestos Internos', legalBasisHint: 'Ley sobre Impuesto a la Renta, art. 42 bis N°1', description: 'Monto máximo mensual del APV régimen B rebajable de la base imponible (UF del último día del mes).' },
  { code: 'APV_TOPE_ANUAL_UF', name: 'APV — tope anual conjunto', category: 'APV', unit: 'UF', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2, max: 100000,
    officialSource: 'Servicio de Impuestos Internos', legalBasisHint: 'Ley sobre Impuesto a la Renta, art. 42 bis', description: 'Tope anual del ahorro previsional voluntario (UF al 31 de diciembre).' },
  pct('APV_A_BONIFICACION_PCT', 'APV régimen A — bonificación fiscal', 'APV', 'Superintendencia de Pensiones / SII', 'DL 3.500, art. 20 O', 'Bonificación fiscal sobre el ahorro del régimen A.'),
  { code: 'APV_A_BONIFICACION_TOPE_UTM', name: 'APV régimen A — tope anual de la bonificación', category: 'APV', unit: 'UTM', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2, max: 1000,
    officialSource: 'Superintendencia de Pensiones / SII', legalBasisHint: 'DL 3.500, art. 20 O', description: 'Tope anual de la bonificación fiscal del régimen A.' },
  // --- Impuesto Único ---
  // Tabla NORMATIVA (tramos, factores y rebajas en UTM): se versiona solo cuando cambia la ley.
  // La tabla mensual en pesos no se digita: CT-08 la genera con la UTM aprobada del mes. El código
  // se conserva por compatibilidad (las versiones mensuales históricas siguen siendo válidas).
  { code: 'IUSC_TABLA_MENSUAL', name: 'Tabla normativa del Impuesto Único de Segunda Categoría (tramos en UTM)', category: 'IMPUESTO_UNICO', unit: 'UTM', periodicity: 'RANGE', valueType: 'TABLE', scope: 'GLOBAL', decimals: 4,
    officialSource: 'Servicio de Impuestos Internos', legalBasisHint: 'Ley sobre Impuesto a la Renta, art. 43 N°1',
    description: 'Tramos en UTM con factor y cantidad a rebajar, con vigencia desde/hasta; nueva versión solo ante un cambio normativo. La tabla mensual en pesos se genera con la UTM aprobada del período.' },
  // --- Gratificación (Código del Trabajo) ---
  pct('GRATIF_ART50_PCT', 'Gratificación art. 50 — porcentaje de lo devengado', 'GRATIFICACION', 'Dirección del Trabajo', 'Código del Trabajo, art. 50', 'Porcentaje de lo devengado en el ejercicio por remuneraciones mensuales.'),
  { code: 'GRATIF_ART50_TOPE_IMM', name: 'Gratificación art. 50 — tope anual en ingresos mínimos', category: 'GRATIFICACION', unit: 'IMM', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 2, max: 100,
    officialSource: 'Dirección del Trabajo', legalBasisHint: 'Código del Trabajo, art. 50', description: 'Tope anual de la gratificación del art. 50 (IMM vigente al 31 de diciembre).' },
  // --- Ley 16.744 ---
  pct('MUTUAL_COTIZACION_BASICA_PCT', 'Ley 16.744 — cotización básica', 'ACCIDENTES', 'Dirección del Trabajo / SUSESO', 'Ley 16.744', 'Cotización básica de cargo del empleador.'),
  pct('MUTUAL_COTIZACION_EXTRAORDINARIA_PCT', 'Ley 16.744 — cotización extraordinaria', 'ACCIDENTES', 'SUSESO', 'Normativa Ley 16.744 (SUSESO)', 'Cotización extraordinaria de cargo del empleador.'),
  pct('MUTUAL_SANNA_PCT', 'Seguro SANNA (Ley 21.063)', 'ACCIDENTES', 'SUSESO', 'Ley 21.063', 'Cotización para el seguro de acompañamiento de niños y niñas (SANNA).'),
  // --- Asignación familiar (cálculo pasivo de control; el pago usa la valorización oficial) ---
  { code: 'ASIG_FAM_TRAMO_A_LIMITE_CLP', name: 'Asignación familiar — ingreso máximo del tramo A', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Ingreso mensual (promedio del semestre de referencia) hasta el cual rige el tramo A.', nature: 'ANUAL', reviewAfterMonths: 12 },
  { code: 'ASIG_FAM_TRAMO_A_MONTO_CLP', name: 'Asignación familiar — monto por carga del tramo A', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Monto mensual por carga simple del tramo A (la carga doble paga el doble).', nature: 'ANUAL', reviewAfterMonths: 12 },
  { code: 'ASIG_FAM_TRAMO_B_LIMITE_CLP', name: 'Asignación familiar — ingreso máximo del tramo B', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Ingreso mensual (promedio del semestre de referencia) hasta el cual rige el tramo B.', nature: 'ANUAL', reviewAfterMonths: 12 },
  { code: 'ASIG_FAM_TRAMO_B_MONTO_CLP', name: 'Asignación familiar — monto por carga del tramo B', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Monto mensual por carga simple del tramo B (la carga doble paga el doble).', nature: 'ANUAL', reviewAfterMonths: 12 },
  { code: 'ASIG_FAM_TRAMO_C_LIMITE_CLP', name: 'Asignación familiar — ingreso máximo del tramo C', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Ingreso mensual (promedio del semestre de referencia) hasta el cual rige el tramo C.', nature: 'ANUAL', reviewAfterMonths: 12 },
  { code: 'ASIG_FAM_TRAMO_C_MONTO_CLP', name: 'Asignación familiar — monto por carga del tramo C', category: 'ASIGNACION_FAMILIAR', unit: 'CLP', periodicity: 'RANGE', valueType: 'NUMBER', scope: 'GLOBAL', decimals: 0,
    officialSource: 'Superintendencia de Seguridad Social (SUSESO) / IPS', legalBasisHint: 'DFL 150 de 1981 y ley de reajuste vigente', description: 'Monto mensual por carga simple del tramo C (la carga doble paga el doble).', nature: 'ANUAL', reviewAfterMonths: 12 },
  pct('MUTUAL_COTIZACION_ADICIONAL_PCT', 'Ley 16.744 — cotización adicional diferenciada (por empleador)', 'ACCIDENTES', 'Mutualidad / ISL / SUSESO', 'Ley 16.744; DS 67 de 1999', 'Tasa adicional según actividad y siniestralidad de cada empleador.', 'LEGAL_ENTITY'),
];

/**
 * Estructura de la cotización de cargo del empleador (Ley 21.735) por período.
 * Es la ÚNICA forma admitida de sumar sus componentes: cada código aparece una
 * sola vez y el SIS es un componente, no un cargo adicional. Los períodos
 * anteriores no están modelados y deben definirse antes de calcularlos.
 */
export const EMPLOYER_PENSION_STRUCTURE: ReadonlyArray<{ from: string; total: string; components: readonly string[] }> = [
  {
    from: '2026-08-01',
    total: 'APORTE_EMPLEADOR_21735_TOTAL_PCT',
    components: ['APORTE_EMPLEADOR_21735_CCI_PCT', 'SIS_TASA_PCT', 'APORTE_EMPLEADOR_21735_CEV_PCT', 'APORTE_EMPLEADOR_21735_CRP_PCT'],
  },
];

/** Componentes vigentes en la fecha (YYYY-MM-DD) o null si la estructura no está modelada. */
export function employerPensionStructureOn(day: string) {
  return [...EMPLOYER_PENSION_STRUCTURE].reverse().find((s) => s.from <= day) ?? null;
}

/**
 * Clasificación de vigencia por código (lo no listado se deriva de la periodicidad). Los ANUALES
 * avisan revisión a los 12 meses del inicio de la versión vigente, sin vencer: siguen rigiendo
 * hasta que se apruebe la versión que los reemplaza.
 */
const NATURE_BY_CODE: Record<string, { nature: ParameterNature; reviewAfterMonths?: number }> = {
  TOPE_IMPONIBLE_AFP_SALUD_UF: { nature: 'ANUAL', reviewAfterMonths: 12 },
  TOPE_IMPONIBLE_AFC_UF: { nature: 'ANUAL', reviewAfterMonths: 12 },
  IMM_GENERAL: { nature: 'ANUAL', reviewAfterMonths: 12 },
  IMM_MENORES_MAYORES: { nature: 'ANUAL', reviewAfterMonths: 12 },
  IMM_NO_REMUNERACIONAL: { nature: 'ANUAL', reviewAfterMonths: 12 },
  APV_TOPE_ANUAL_UF: { nature: 'ANUAL', reviewAfterMonths: 12 },
  APORTE_EMPLEADOR_21735_TOTAL_PCT: { nature: 'GRADUAL' },
  APORTE_EMPLEADOR_21735_CCI_PCT: { nature: 'GRADUAL' },
  APORTE_EMPLEADOR_21735_CEV_PCT: { nature: 'GRADUAL' },
  APORTE_EMPLEADOR_21735_CRP_PCT: { nature: 'GRADUAL' },
  APORTE_EMPLEADOR_21735_SIS_CEV_PCT: { nature: 'GRADUAL' },
};

/** Naturaleza de la vigencia de un parámetro (A periódico, B prolongado, C anual, D gradual). */
export function natureOf(def: LegalParameterDefinition): { nature: ParameterNature; reviewAfterMonths: number | null } {
  const o = NATURE_BY_CODE[def.code];
  const nature = def.nature ?? o?.nature ?? (def.periodicity === 'RANGE' ? 'PROLONGADO' : 'PERIODICO');
  return { nature, reviewAfterMonths: def.reviewAfterMonths ?? o?.reviewAfterMonths ?? null };
}

const BY_CODE = new Map([...LEGAL_PARAMETER_CATALOG, ...APS_LEGAL_PARAMETERS].map((d) => [d.code, d]));

export function getDefinition(code: string): LegalParameterDefinition | undefined {
  return BY_CODE.get(code);
}

/** Clave de ámbito almacenada en LegalParameter.scopeKey. */
export function scopeKeyFor(def: LegalParameterDefinition, scopeRef?: string | null): string {
  return def.scope === 'GLOBAL' ? 'GLOBAL' : `${def.scope}:${scopeRef ?? ''}`;
}
