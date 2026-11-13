/**
 * PROC-003 — Ficha declarativa de cada procedimiento del motor (fuente única junto al código
 * de los algoritmos). Describe, sin ejecutar nada: granularidad, entradas (elementos de Clases
 * de Datos, valores del motor, líneas previas y tablas), operaciones en secuencia, condiciones
 * y ramas, excepciones (bloqueos y no verificables), salidas (conceptos y valores del motor) y
 * la documentación y el fundamento normativo por defecto (las versiones de DOCUMENTACIÓN
 * aprobadas en Def. Proc. Cálculo prevalecen). El motor ejecutor no depende de esta ficha.
 *
 * Las referencias normativas son indicativas y deben verificarse con el instrumento oficial.
 */
export type InputKind = 'DATO' | 'VALOR_MOTOR' | 'LINEAS' | 'TABLA' | 'CONFIGURACION';
export interface ManifestInput { kind: InputKind; ref: string; description: string }
export interface ProcedureManifest {
  code: string;
  /** Versión del algoritmo a la que corresponde la ficha. */
  version: number;
  granularity: 'CONTRATO' | 'COLABORADOR' | 'LIQUIDACION' | 'CONCEPTO';
  inputs: ManifestInput[];
  operations: string[];
  conditions: string[];
  exceptions: string[];
  outputs: { concepts: string[]; values: string[] };
  functional: string;
  normativeBasis: string[];
}

/**
 * Origen operativo de los elementos de Clases de Datos (tabla y campo de Gestión de Personas que
 * los alimentan vía integración). Nómina nunca los lee directamente: solo integrados.
 */
export const DATA_ITEM_ORIGINS: Record<string, string> = {
  'CTR.EMPLEADOR': 'Contract.legalEntityId', 'CTR.REGIMEN': 'Contract.laborRegimeId', 'CTR.CALIDAD': 'Contract.contractTypeId',
  'CTR.ESTAMENTO': 'Contract.staffCategoryId', 'CTR.FECHA_INICIO': 'Contract.startDate', 'CTR.FECHA_TERMINO': 'Contract.endDate',
  'CTR.GRATIF_MODALIDAD': 'Contract.gratificationMode', 'CTR.SUELDO_BASE': 'Contract.baseSalary (+ anexos y eventos de sueldo)',
  'CTR.JORNADA_SEMANAL': 'Contract.weeklyHours (+ anexos y eventos)', 'CTR.CENTRO_COSTO': 'Contract.costCenterId (+ anexos y eventos)',
  'CTR.POSICION': 'Contract.positionId (+ anexos y eventos)', 'CTR.AREA': 'Position.departmentId del cargo vigente',
  'CTR.INICIO_RELACION': 'Contract (contratos contiguos del mismo empleador) + EventReason del contrato + EmployeeEvent TERMINATION',
  'CTR.CONTINUIDAD': 'Contract + EventReason del contrato + EmployeeEvent TERMINATION',
  'PRE.AFP': 'EmployeeAfp.afpId', 'PRE.TRABAJO_PESADO': 'EmployeeAfp.heavyWork', 'PRE.FONDO': 'EmployeeAfp.fundType', 'PRE.FECHA_AFILIACION': 'EmployeeAfp.affiliationDate',
  'SAL.INSTITUCION': 'HealthAffiliation.healthInstitutionId', 'SAL.PLAN_UF': 'HealthAffiliation.planUfValue',
  'BAN.CUENTA_PAGO': 'EmployeeBankAccount (cuenta principal vigente)', 'TRI.RUT': 'Employee.rut',
  'APV.PRODUCTO': 'EmployeePensionSaving.productType', 'APV.MODALIDAD': 'EmployeePensionSaving.contributionMode', 'APV.PORCENTAJE': 'EmployeePensionSaving.percentage',
  'APV.MONTO': 'EmployeePensionSaving.amount', 'APV.MONEDA': 'EmployeePensionSaving.currency', 'APV.REGIMEN_TRIBUTARIO': 'EmployeePensionSaving.taxRegime',
  'HAB.NOVEDAD': 'PayrollInput (imputaciones de haberes aprobadas)', 'DES.NOVEDAD': 'PayrollInput (imputaciones de descuentos aprobadas)',
  'BIE.BIENIOS': 'Contract + EmployeeExperienceRecord aprobados (Control de Bienios)',
};

const d = (ref: string, description: string): ManifestInput => ({ kind: 'DATO', ref, description });
const v = (ref: string, description: string): ManifestInput => ({ kind: 'VALOR_MOTOR', ref, description });
const p = (ref: string, description: string): ManifestInput => ({ kind: 'CONFIGURACION', ref, description });

export const PROCEDURE_MANIFESTS: Record<string, ProcedureManifest> = {
  'CORE-ANTECEDENTES': {
    code: 'CORE-ANTECEDENTES', version: 4, granularity: 'COLABORADOR',
    inputs: [d('CTR.SUELDO_BASE', 'Sueldo base vigente de cada contrato'), d('CTR.CALIDAD', 'Tipo de contrato'), d('CTR.ESTAMENTO', 'Estamento'), d('CTR.CENTRO_COSTO', 'Centro de costo'),
      d('CTR.AREA', 'Área'), d('CTR.POSICION', 'Cargo'), d('CTR.JORNADA_SEMANAL', 'Jornada'), d('HAB.NOVEDAD', 'Imputaciones de haberes aprobadas del período'), d('DES.NOVEDAD', 'Imputaciones de descuentos aprobadas del período'),
      d('PRE.AFP', 'Afiliación AFP vigente'), d('SAL.INSTITUCION', 'Afiliación de salud vigente'), d('AFA.PAGO_MES', 'Asignación familiar oficial del mes (Clase AFA)'), d('AFA.PAGO_RETRO', 'Asignación familiar retroactiva oficial (Clase AFA)'), d('AFA.PAGO_CARGAS', 'Cargas que generan pago (Clase AFA)')],
    operations: ['Consolida los contratos del proceso (el más antiguo es el principal)', 'Incorpora las imputaciones aprobadas (cantidad × valor unitario o monto)', 'Registra los códigos de haberes del período'],
    conditions: ['Solo contratos del empleador, régimen y período del proceso'],
    exceptions: ['Contrato sin sueldo base integrado: INCONSISTENTE', 'Imputación aprobada sin monto valorizado: INCONSISTENTE', 'Sin AFP o sin salud vigente: INCONSISTENTE'],
    outputs: { concepts: ['Imputaciones HAB/DES aprobadas', 'ASIGNACION_FAMILIAR', 'ASIGNACION_FAMILIAR_RETROACTIVA'], values: ['EARNING_CODES', 'TIPO:<contrato>'] },
    functional: 'Lee los antecedentes del colaborador exclusivamente desde Clases de Datos integradas al corte del cálculo.', normativeBasis: [],
  },
  'CORE-SPLITTER': {
    code: 'CORE-SPLITTER', version: 1, granularity: 'CONTRATO',
    inputs: [d('CTR.SUELDO_BASE', 'Tramos de sueldo base'), d('CTR.JORNADA_SEMANAL', 'Tramos de jornada'), d('CTR.CALIDAD', 'Tramos del tipo de contrato'), d('CTR.ESTAMENTO', 'Tramos del estamento'),
      d('CTR.POSICION', 'Tramos de la posición'), d('CTR.AREA', 'Tramos del área'), d('CTR.CENTRO_COSTO', 'Tramos del centro de costo'), d('LIC.MEDICA', 'Licencias médicas del período (inicio y término)')],
    operations: ['Cortes en cada inicio de vigencia y en el día siguiente a cada término, dentro de la ventana del contrato', 'Un corte sin cambio de valor se funde con el segmento anterior',
      'Días computables por la regla del régimen (mes comercial de 30 días en el Código del Trabajo); la suma de los segmentos es exactamente los días del contrato',
      'Imputaciones HAB/DES: al segmento de su fecha (distribución contable)'],
    conditions: ['Solo regímenes con regla de días (Código del Trabajo)'], exceptions: ['Elemento ausente del catálogo: no genera cortes (nota)'],
    outputs: { concepts: [], values: ['Segmentos del período (traza: segments)', 'Distribución contable (traza: costDistribution)'] },
    functional: 'Segmenta el período por los cambios de antecedentes que afectan montos, elegibilidad, tiempo o imputación contable; la liquidación sigue siendo una sola.', normativeBasis: [],
  },
  'CT-01': {
    code: 'CT-01', version: 2, granularity: 'CONTRATO',
    inputs: [d('CTR.SUELDO_BASE', 'Tramos de sueldo base del contrato en el período'), d('CTR.FECHA_INICIO', 'Inicio del contrato'), d('CTR.FECHA_TERMINO', 'Término del contrato'), v('Segmentos (CORE-SPLITTER)', 'Días computables de cada segmento')],
    operations: ['Por sueldo vigente (segmentos consecutivos con el mismo sueldo): sueldo mensual × días computables / 30, un redondeo', 'DIAS:<contrato> = días comerciales del contrato; DIAS_TRABAJADOS = máximo entre contratos (tope 30)'],
    conditions: ['Mes comercial de 30 días (criterio de cálculo a ratificar)'], exceptions: [],
    outputs: { concepts: ['SUELDO_BASE'], values: ['DIAS:<contrato>', 'DIAS_TRABAJADOS'] },
    functional: 'Sueldo base devengado del período, prorrateado por los tramos de vigencia del sueldo y del contrato.', normativeBasis: ['Código del Trabajo: remuneración convenida (sueldo)'],
  },
  'CT-01L': {
    code: 'CT-01L', version: 2, granularity: 'CONTRATO',
    inputs: [d('LIC.MEDICA', 'Licencias médicas del período (módulo de Licencias Médicas)'), d('LIC.MEDICA_CARENCIA_DIAS', 'Días de carencia de la valorización vigente'),
      d('LIC.MEDICA_CARENCIA_EMPLEADOR', 'Obligación legal o pactada de pagar la carencia'), d('LIC.MEDICA_COMPLEMENTO_DIARIO', 'Complemento diario pactado por tope'),
      d('LIC.MEDICA_SUBSIDIO_DIARIO', 'Subsidio diario referencial'), d('LIC.MEDICA_RESPONSABLE', 'Responsable de remuneraciones durante el reposo'), v('DIAS:<contrato>', 'Días comerciales del contrato (tope del ajuste)')],
    operations: ['LICENCIA_MEDICA_AJUSTE = − Σ sueldo vigente de cada segmento × días comerciales de licencia del segmento / 30', 'LICENCIA_MEDICA_CARENCIA = Σ sueldo vigente × días comerciales de carencia / 30 (solo con obligación)',
      'LICENCIA_MEDICA_COMPLEMENTO_TOPE = complemento diario × días subsidiados (solo pactado)', 'LICENCIA_MEDICA_DIAS, _SUBSIDIO_REFERENCIAL y _APORTE_EMPLEADOR: informativos (no integran totales)'],
    conditions: ['Responsable EMPLEADOR (continuidad remuneracional): sin ajuste', 'Sin valorización: solo ajuste; carencia y complemento no se calculan'], exceptions: [],
    outputs: { concepts: ['LICENCIA_MEDICA_AJUSTE', 'LICENCIA_MEDICA_CARENCIA', 'LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'LICENCIA_MEDICA_DIAS', 'LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL', 'LICENCIA_MEDICA_APORTE_EMPLEADOR'], values: [] },
    functional: 'Efectos de las licencias médicas en la remuneración: el subsidio de la entidad pagadora reemplaza la remuneración de los días de licencia; el empleador solo paga carencia o complementos con obligación.',
    normativeBasis: ['DFL 44 de 1978 (subsidio por incapacidad laboral, art. 14 carencia)', 'Código del Trabajo: la remuneración corresponde a los días trabajados'],
  },
  'CT-02': {
    code: 'CT-02', version: 2, granularity: 'COLABORADOR',
    inputs: [d('ASI.HORAS_EXTRA', 'Horas extraordinarias declaradas del contrato'), d('ASI.DIAS_TRABAJADOS', 'Días efectivamente trabajados del período (semana corrida)'), d('CTR.JORNADA_SEMANAL', 'Jornada semanal pactada'), d('CTR.SUELDO_BASE', 'Sueldo convenido'),
      d('CTR.GRATIF_MODALIDAD', 'Modalidad de gratificación pactada (contrato principal)'), { kind: 'LINEAS', ref: 'Haberes imponibles del período', description: 'Base de la semana corrida (conceptos marcados) y de la gratificación' }, v('DIAS:<contrato principal>', 'Días del contrato principal (tope proporcional)')],
    operations: ['HORAS_EXTRAORDINARIAS = horas × máx(sueldo convenido; IMM_GENERAL × jornada / jornada máxima) × 7 / (30 × jornada) × 1,5',
      'SEMANA_CORRIDA = Σ variable que integra su base / días trabajados × (domingos + festivos nacionales con contrato)',
      'base gratificación = haberes imponibles devengados (incluye horas extraordinarias y semana corrida)', 'tope mensual = GRATIF_ART50_TOPE_IMM × IMM_GENERAL / 12 × días / 30', 'GRATIFICACION = mín(base × GRATIF_ART50_PCT / 100; tope)'],
    conditions: ['Horas: solo con declaración ASI.HORAS_EXTRA mayor que 0', 'Semana corrida: solo si hay líneas de conceptos marcados «integra la base de la semana corrida»', 'Gratificación: solo modalidad ART_50; ART_47 se liquida anualmente; sin modalidad no se calcula'],
    exceptions: ['Parámetro faltante: bloquea el definitivo', 'Horas sin jornada semanal: bloquea', 'Variable con base de semana corrida sin días trabajados declarados: bloquea (no se supone un divisor)'],
    outputs: { concepts: ['HORAS_EXTRAORDINARIAS', 'SEMANA_CORRIDA', 'GRATIFICACION'], values: [] },
    functional: 'Remuneraciones con regla legal propia (horas extraordinarias y semana corrida) y gratificación legal mensual según la modalidad pactada.',
    normativeBasis: ['Código del Trabajo art. 32 inc. 3 (recargo 50 %; base mínima el ingreso mínimo, Ley 20.281)', 'Código del Trabajo art. 45 (semana corrida, Ley 20.281)', 'Código del Trabajo art. 50 (25 % con tope de 4,75 IMM anual) y art. 47'],
  },
  'CT-03': {
    code: 'CT-03', version: 2, granularity: 'COLABORADOR',
    inputs: [{ kind: 'LINEAS', ref: 'Haberes del período', description: 'Marcas imponible, salud, cesantía y tributable de cada haber' }],
    operations: ['UF = valor UF aprobado al último día del período', 'IMPONIBLE = Σ haberes imponibles; IMPONIBLE_TOPADO = mín(IMPONIBLE; TOPE_IMPONIBLE_AFP_SALUD_UF × UF) — base de AFP, comisión, SIS, Ley 21.735 y Ley 16.744', 'SALUD_BASE = mín(Σ haberes afectos a salud; tope AFP/salud)', 'TRIBUTABLE_BRUTO = Σ haberes tributables',
      'AFC_BASE:<contrato> = haberes afectos a cesantía de cada contrato con TOPE_IMPONIBLE_AFC_UF × UF repartido proporcionalmente'],
    conditions: ['Haberes no asignados a un contrato: al contrato principal'], exceptions: ['Parámetro faltante: bloquea el definitivo', 'Sin UF o tope vigente: la base topada NO se determina (nunca se usa la remuneración sin tope); CT-04, CT-05, CT-06, CT-07 porcentual, CT-07S sobre base topada, CT-08 y CT-10 no generan líneas'],
    outputs: { concepts: [], values: ['IMPONIBLE', 'IMPONIBLE_TOPADO', 'SALUD_BASE', 'TRIBUTABLE_BRUTO', 'UF', 'AFC_BASE:<contrato>'] },
    functional: 'Determina las bases imponible, de salud, tributable y del seguro de cesantía con sus topes.', normativeBasis: ['DL 3.500 (tope imponible)', 'Ley 19.728 (tope imponible del seguro de cesantía)'],
  },
  'CT-04': {
    code: 'CT-04', version: 1, granularity: 'COLABORADOR',
    inputs: [v('IMPONIBLE_TOPADO', 'Base topada (CT-03)'), d('PRE.AFP', 'AFP del trabajador (para su comisión)'), d('PRE.TRABAJO_PESADO', 'Marca de trabajo pesado')],
    operations: ['AFP = IMPONIBLE_TOPADO × AFP_COTIZACION_OBLIGATORIA_PCT / 100', 'AFP_COMISION = IMPONIBLE_TOPADO × AFP_COMISION_PCT(AFP) / 100'],
    conditions: [], exceptions: ['Trabajo pesado: sin parámetro de sobrecotización, bloquea', 'Parámetro faltante: bloquea el definitivo'],
    outputs: { concepts: ['AFP', 'AFP_COMISION'], values: ['AFP_TRABAJADOR'] },
    functional: 'Cotización obligatoria de pensiones y comisión de la administradora.', normativeBasis: ['DL 3.500 (cotización obligatoria y comisión)'],
  },
  'CT-05': {
    code: 'CT-05', version: 1, granularity: 'COLABORADOR',
    inputs: [v('SALUD_BASE', 'Base de salud topada (CT-03)'), d('SAL.INSTITUCION', 'Institución de salud (Fonasa o Isapre)'), d('SAL.PLAN_UF', 'Plan pactado en UF (Isapre)'), v('UF', 'UF del período')],
    operations: ['SALUD = SALUD_BASE × SALUD_COTIZACION_PCT / 100', 'Isapre: SALUD_ADICIONAL = plan UF × UF − SALUD (si es positivo)'],
    conditions: ['Adicional solo con Isapre y plan pactado'], exceptions: ['Isapre sin plan: solo el 7 % legal (nota)', 'Parámetro faltante: bloquea el definitivo'],
    outputs: { concepts: ['SALUD', 'SALUD_ADICIONAL'], values: ['SALUD_LEGAL'] },
    functional: 'Cotización legal de salud y diferencia del plan pactado con Isapre.', normativeBasis: ['Normativa de salud: cotización legal del 7 % y plan pactado con Isapre'],
  },
  'CT-06': {
    code: 'CT-06', version: 1, granularity: 'CONTRATO',
    inputs: [v('AFC_BASE:<contrato>', 'Base del seguro de cesantía del contrato (CT-03)'), d('CTR.CALIDAD', 'Tipo de contrato'), d('CTR.FECHA_INICIO', 'Inicio del contrato'),
      d('CTR.INICIO_RELACION', 'Inicio de la relación laboral'), d('CTR.CONTINUIDAD', 'Continuidad acreditada de la relación'), p('Versión de aplicabilidad (PROC-001)', 'Régimen, tipo de contrato, estamento y condiciones')],
    operations: ['Rama según tipo de contrato y años de la relación laboral', 'AFC = base × tasa trabajador / 100 (solo si es positivo)', 'AFC_EMPLEADOR = base × tasa empleador / 100',
      'Destino del aporte del empleador: Fondo Solidario (parámetro FCS) y Cuenta Individual (diferencia), informativo'],
    conditions: ['INDEFINIDO con menos de 11 años en la relación: AFC_*_INDEFINIDO_PCT', 'INDEFINIDO con 11 o más años en la relación: AFC_*_INDEFINIDO_11_ANIOS_PCT (empleador íntegro al Fondo Solidario)',
      'PLAZO_FIJO o POR_OBRA_O_FAENA: AFC_*_PLAZO_FIJO_PCT', 'Contrato excluido por la versión de aplicabilidad vigente: sin descuento ni aporte'],
    exceptions: ['Tipo de contrato sin regla: bloquea', 'Continuidad no acreditada que cambia el límite de 11 años: bloquea', 'Aplicabilidad no verificable: bloquea', 'Parámetro faltante: bloquea',
      'El saldo y los giros de la Cuenta Individual no condicionan la cotización'],
    outputs: { concepts: ['AFC', 'AFC_EMPLEADOR'], values: ['AFC_TRABAJADOR'] },
    functional: 'Seguro de cesantía del trabajador y del empleador por contrato, con el límite de 11 años por relación laboral.',
    normativeBasis: ['Ley 19.728 (seguro de cesantía): cotizaciones del trabajador y del empleador, Fondo de Cesantía Solidario y límite de 11 años por relación laboral'],
  },
  'CT-07': {
    code: 'CT-07', version: 1, granularity: 'COLABORADOR',
    inputs: [d('APV.PRODUCTO', 'Tipo de producto'), d('APV.MODALIDAD', 'Monto o porcentaje'), d('APV.PORCENTAJE', 'Porcentaje pactado'), d('APV.MONTO', 'Monto pactado'), d('APV.MONEDA', 'Moneda'),
      d('APV.REGIMEN_TRIBUTARIO', 'Régimen A o B'), v('IMPONIBLE_TOPADO', 'Base para el porcentaje'), v('UF', 'Conversión de montos en UF')],
    operations: ['Monto = IMPONIBLE_TOPADO × porcentaje, o monto pactado (UF × valor UF)', 'Línea APV_A, APV_B o AHORRO_VOLUNTARIO según producto y régimen'],
    conditions: ['Depósito convenido: aporte del empleador, no se descuenta'], exceptions: ['Moneda sin conversión: bloquea', 'APV sin régimen tributario: bloquea'],
    outputs: { concepts: ['APV_A', 'APV_B', 'AHORRO_VOLUNTARIO'], values: ['APV_B'] },
    functional: 'Ahorro previsional voluntario con descuento por planilla.', normativeBasis: ['DL 3.500 (ahorro previsional voluntario)', 'Ley sobre Impuesto a la Renta art. 42 bis (régimen tributario B)'],
  },
  'CT-07S': {
    code: 'CT-07S', version: 1, granularity: 'CONTRATO',
    inputs: [d('SIN.AFILIACION', 'Organización (vigencia = afiliación)'), d('SIN.CUOTA_TIPO', 'Pesos, porcentaje o UF'), d('SIN.CUOTA_VALOR', 'Valor de la cuota vigente'), d('SIN.CUOTA_BASE', 'Base porcentual, mes parcial y fecha de la UF'),
      d('SIN.CONCEPTO', 'Concepto de descuento de la organización'), d('SIN.CUOTA_CLASE', 'Ordinaria o extraordinaria'), v('IMPONIBLE', 'Base porcentual inicial (imponible del contrato)'), v('UF', 'Conversión de cuotas en UF')],
    operations: ['Por tramo de cuota vigente: pesos; porcentaje × base definida; UF × valor UF a la fecha configurada', 'Mes parcial: proporcional (días comerciales), completa o sin cobro, según la cuota aprobada', 'Una línea por afiliación y clase de cuota, con el concepto de la organización'],
    conditions: ['Solo afiliaciones vigentes en el período (la desafiliación cierra la vigencia)'], exceptions: ['Base o tipo de cuota no definidos o concepto inexistente: bloquea'],
    outputs: { concepts: [], values: [] },
    functional: 'Cuotas sindicales y gremiales descontadas por planilla.', normativeBasis: ['Código del Trabajo arts. 58 y 261 (descuento de cuotas sindicales)', 'Ley 19.296 (asociaciones de funcionarios)'],
  },
  'CT-08': {
    code: 'CT-08', version: 2, granularity: 'COLABORADOR',
    inputs: [v('TRIBUTABLE_BRUTO', 'CT-03'), v('AFP_TRABAJADOR', 'CT-04'), v('SALUD_LEGAL', 'CT-05'), v('AFC_TRABAJADOR', 'CT-06'), v('APV_B', 'CT-07'), { kind: 'TABLA', ref: 'IUSC_TABLA_MENSUAL', description: 'Tabla normativa del Impuesto Único (tramos en UTM)' }],
    operations: ['APV B deducible = mín(APV_B; APV_B_TOPE_MENSUAL_UF × UF)', 'BASE_TRIBUTABLE = TRIBUTABLE_BRUTO − AFP − salud legal − AFC trabajador − APV B deducible', 'Tabla mensual en pesos = límites y rebajas en UTM × UTM del período (2 decimales, como publica el SII)', 'IMPUESTO_UNICO = base × factor del tramo − cantidad a rebajar en pesos (pesos enteros, mínimo 0)'],
    conditions: [], exceptions: ['Sin UTM aprobada del período o sin tabla normativa vigente: bloquea (no se registra impuesto $0)'],
    outputs: { concepts: ['IMPUESTO_UNICO'], values: ['BASE_TRIBUTABLE'] },
    functional: 'Impuesto Único de Segunda Categoría sobre la remuneración tributable.', normativeBasis: ['Ley sobre Impuesto a la Renta: Impuesto Único de Segunda Categoría (arts. 42 N° 1 y 43)'],
  },
  'CT-10': {
    code: 'CT-10', version: 2, granularity: 'COLABORADOR',
    inputs: [v('IMPONIBLE_TOPADO', 'Base topada (CT-03)')],
    operations: ['Cada aporte = IMPONIBLE_TOPADO × tasa / 100 (SIS, Ley 21.735 CCI, CEV, CRP; Ley 16.744 básica, extraordinaria hasta 2019, adicional del empleador; SANNA)'],
    conditions: ['Cotización adicional diferenciada por empleador', 'v2: cotización extraordinaria solo en períodos hasta el 31-12-2019 (Ley 19.578 art. 6° transitorio); desde 2020 el 0,03 % es SANNA'], exceptions: ['Componentes de la Ley 21.735 que no suman el total de control: bloquea', 'Parámetro faltante: bloquea'],
    outputs: { concepts: ['SIS_EMPLEADOR', 'APORTE_21735_CCI', 'APORTE_21735_CEV', 'APORTE_21735_CRP', 'MUTUAL_BASICA', 'MUTUAL_EXTRAORDINARIA', 'MUTUAL_SANNA', 'MUTUAL_ADICIONAL'], values: [] },
    functional: 'Cotizaciones de cargo del empleador (no afectan el líquido).', normativeBasis: ['DL 3.500 (SIS)', 'Ley 21.735 (aporte del empleador)', 'Ley 16.744 (seguro de accidentes del trabajo)', 'Ley 19.578 art. 6° transitorio (cotización extraordinaria hasta 31-12-2019)', 'Ley 21.010 y Ley 21.063 (SANNA)'],
  },
  'CT-09': {
    code: 'CT-09', version: 2, granularity: 'LIQUIDACION',
    inputs: [{ kind: 'LINEAS', ref: 'Todas las líneas del trabajador', description: 'Haberes y descuentos' }, v('BASE_TRIBUTABLE', 'CT-08'), v('IMPONIBLE_TOPADO', 'CT-03'), v('SALUD_BASE', 'CT-03')],
    operations: ['Totales de haberes, descuentos legales y otros', 'Líquido = haberes − descuentos', 'Costo del empleador = Σ aportes del empleador'],
    conditions: [], exceptions: ['Líquido negativo: bloquea'],
    outputs: { concepts: ['Totales y líquido'], values: ['COSTO_EMPLEADOR'] },
    functional: 'Totales y remuneración líquida del período.', normativeBasis: ['Código del Trabajo art. 54 (liquidación de remuneraciones)'],
  },
  'CORE-FORMULAS': {
    code: 'CORE-FORMULAS', version: 4, granularity: 'CONCEPTO',
    inputs: [p('Versiones activas de conceptos configurables', 'Fórmula, condiciones, cobertura, reajustabilidad, dependencias, proporcionalidad y redondeo'), v('SUELDO_BASE, SUELDO_DEVENGADO, DIAS_TRABAJADOS, HORAS_SEMANALES', 'Variables del motor por contrato'),
      p('Parámetros y tablas configurables', 'PayrollParameterValue y PayrollTableRow vigentes'), d('Consultas especializadas', 'Clases de Datos del colaborador (instantánea al corte)')],
    operations: ['Por contrato: elegibilidad (cobertura y condiciones) y cálculo (monto base, fórmula, dependencias, proporcionalidad única y redondeo)',
      'Proporcional con varios segmentos: cobertura, sueldo, jornada y monto base por segmento; Σ teórico × días / 30 con un redondeo'],
    conditions: ['Una versión por concepto: simulada o la de alcance más específico', 'Versión vigente en el período (activa o ya reemplazada): recálculos históricos reproducibles',
      'Grupo objetivo (criterios sobre Clases de Datos) por segmento o al cierre, según el comportamiento frente al Splitter', 'Etapa PRE: antes de las bases legales; precisión decimal'], exceptions: ['No verificable o bloqueado: bloquea la liquidación', 'Dependencia circular: bloquea', 'Concepto legal: la fórmula no se aplica'],
    outputs: { concepts: ['Conceptos configurables activos'], values: [] },
    functional: 'Ejecuta los procedimientos configurables definidos por el operador (Maestro de conceptos) dentro del mismo motor.', normativeBasis: ['Según el instrumento de cada concepto (contrato, convenio colectivo o política institucional)'],
  },
  'CORE-FORMULAS-POST': {
    code: 'CORE-FORMULAS-POST', version: 1, granularity: 'CONCEPTO',
    inputs: [p('Versiones activas de etapa POST', 'Descuentos, aportes y haberes no imponibles ni tributables'), v('Acumuladores (ACUM_)', 'Bases legales y acumuladores configurables disponibles después de CT-08 y CT-10'), v('Resultados de conceptos (CONCEPTO_)', 'Líneas ya calculadas, incluidas las legales')],
    operations: ['Igual que CORE-FORMULAS, después de las bases, las cotizaciones y el impuesto'],
    conditions: ['Un haber imponible o tributable no se calcula en esta etapa', 'Los totales de CT-09 (líquido, total descuentos, costo) no están disponibles'], exceptions: ['Concepto que alimenta el acumulador que lee: dependencia circular (se rechaza al validar)', 'Acumulador no disponible: bloquea'],
    outputs: { concepts: ['Conceptos configurables de etapa POST'], values: [] },
    functional: 'Conceptos que dependen de bases o acumuladores de la liquidación (p. ej. un descuento porcentual sobre el total de haberes).', normativeBasis: ['Según el instrumento de cada concepto'],
  },
  'CORE-ACUMULADORES': {
    code: 'CORE-ACUMULADORES', version: 1, granularity: 'LIQUIDACION',
    inputs: [p('Acumuladores y su versión vigente', 'PayrollAccumulator / Version / Member'), { kind: 'LINEAS', ref: 'Todas las líneas de la liquidación', description: 'Concepto, tipo y marcas' }, v('Bases y totales del régimen', 'CT-03, CT-08 y CT-09')],
    operations: ['SISTEMA: proyección de la base o total legal', 'CONFIGURABLE: Σ líneas que cumplen los miembros (inclusión/exclusión, signo y factor; cada línea una vez) + acumuladores miembros'],
    conditions: ['Versión vigente al cierre del período (activa o ya reemplazada)'], exceptions: ['Dependencia circular entre acumuladores: sin valor y nota'],
    outputs: { concepts: [], values: ['PayrollResultAccumulator'] },
    functional: 'Calcula y persiste los acumuladores parametrizables de la liquidación.', normativeBasis: [],
  },
};
