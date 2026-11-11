/**
 * PREV-01 — Formato estándar de PREVIRED (105 campos). Reglas puras, sin acceso a datos.
 * Fuente: «Formato de Envío Estándar de Largo Fijo, por posición», Versión 101 (noviembre 2026) y
 * «Formato de Envío Estándar de Largo Variable, por separador», Versión 101 (noviembre 2026), descargados
 * de previred.com el 11-11-2026 (huellas abajo). Las posiciones, largos y tablas se transcriben del documento;
 * cualquier cambio de versión de Previred exige un formato nuevo (no se edita este).
 */
export const PREVIRED_FORMAT = {
  id: 'PREVIRED-105-v101',
  label: 'Previred · formato estándar de 105 campos, versión 101 (noviembre 2026)',
  lineLength: 861,
  sources: [
    { doc: 'Formato de Envío Estándar de Largo Fijo, por posición · Versión 101: Noviembre 2026', url: 'https://www.previred.com/documents/FormatosArchivos/FormatoLargoFijoPorPosicion.pdf', sha256: '240d0a095654aceef5a581d3121620fc564aea0fca0163555a42cb8dfcd391c4' },
    { doc: 'Formato de Envío Estándar de Largo Variable, por separador · Versión 101: Noviembre 2026', url: 'https://www.previred.com/documents/FormatosArchivos/FormatoLargoVariablePorSeparador.pdf', sha256: 'a6ef8cc0cc838695cc525277b68c78e2fe7d1d104ba84d580f9a5f13ed92dd04' },
  ],
  unverified: [
    'Tratamiento de tildes en nombres y apellidos: el formato exige caracteres alfabéticos; GPR los informa en mayúsculas sin tildes (la Ñ se conserva). Confirmar en la primera carga de prueba.',
    'Campo 105 (centro de costos): debe estar configurado previamente en Previred con el mismo código.',
    'Línea 01 (segundo movimiento de personal): GPR informa identificación, movimiento, AFP, jornada y, si es subsidio, RIMA y pagadora; montos en 0 para no duplicar la línea principal. Confirmar con la tabla de Líneas Especiales en la carga de prueba.',
  ],
} as const;

/** N = numérico (ceros a la izquierda), A = alfanumérico (blancos a la derecha), D = decimal 99,99. */
export type FieldKind = 'N' | 'A' | 'D';
export interface PField { n: number; name: string; kind: FieldKind; len: number; start: number }
const F = (n: number, name: string, kind: FieldKind, len: number, start: number): PField => ({ n, name, kind, len, start });

/** Tabla de posición oficial (v101): 105 campos, 861 posiciones. */
export const FIELDS: PField[] = [
  F(1, 'RUT Trabajador', 'N', 11, 1), F(2, 'DV Trabajador', 'A', 1, 12), F(3, 'Apellido Paterno', 'A', 30, 13), F(4, 'Apellido Materno', 'A', 30, 43), F(5, 'Nombres', 'A', 30, 73),
  F(6, 'Sexo', 'A', 1, 103), F(7, 'Nacionalidad', 'N', 1, 104), F(8, 'Tipo Pago', 'N', 2, 105), F(9, 'Período Desde', 'N', 6, 107), F(10, 'Período Hasta', 'N', 6, 113),
  F(11, 'Régimen Previsional', 'A', 3, 119), F(12, 'Tipo Trabajador', 'N', 1, 122), F(13, 'Días Trabajados', 'N', 2, 123), F(14, 'Tipo de Línea', 'A', 2, 125), F(15, 'Código Movimiento de Personal', 'N', 2, 127),
  F(16, 'Fecha Desde', 'A', 10, 129), F(17, 'Fecha Hasta', 'A', 10, 139), F(18, 'Tramo Asignación Familiar', 'A', 1, 149), F(19, 'N° Cargas Simples', 'N', 2, 150), F(20, 'N° Cargas Maternales', 'N', 1, 152),
  F(21, 'N° Cargas Inválidas', 'N', 1, 153), F(22, 'Asignación Familiar', 'N', 6, 154), F(23, 'Asignación Familiar Retroactiva', 'N', 6, 160), F(24, 'Reintegro Cargas Familiares', 'N', 6, 166), F(25, 'Subsidio Trabajador Joven', 'A', 1, 172),
  F(26, 'Código de la AFP', 'N', 2, 173), F(27, 'Renta Imponible AFP / Seguro Social', 'N', 8, 175), F(28, 'Cotización Obligatoria AFP', 'N', 8, 183), F(29, 'Cotización SIS', 'N', 8, 191), F(30, 'Cuenta de Ahorro Voluntario AFP', 'N', 8, 199),
  F(31, 'Renta Imp. Sustitutiva AFP', 'N', 8, 207), F(32, 'Tasa Pactada (Sustitutiva)', 'D', 5, 215), F(33, 'Aporte Indemnización (Sustitutiva)', 'N', 9, 220), F(34, 'N° Períodos (Sustitutiva)', 'N', 2, 229), F(35, 'Período Desde (Sustitutiva)', 'A', 10, 231),
  F(36, 'Período Hasta (Sustitutiva)', 'A', 10, 241), F(37, 'Puesto de Trabajo Pesado', 'A', 40, 251), F(38, '% Cotización Trabajo Pesado', 'D', 5, 291), F(39, 'Cotización Trabajo Pesado', 'N', 6, 296), F(40, 'Código Institución APVI', 'N', 3, 302),
  F(41, 'Número de Contrato APVI', 'A', 20, 305), F(42, 'Forma de Pago APVI', 'N', 1, 325), F(43, 'Cotización APVI', 'N', 8, 326), F(44, 'Cotización Depósitos Convenidos', 'N', 8, 334), F(45, 'Código Institución APVC', 'N', 3, 342),
  F(46, 'Número de Contrato APVC', 'A', 20, 345), F(47, 'Forma de Pago APVC', 'N', 1, 365), F(48, 'Cotización Trabajador APVC', 'N', 8, 366), F(49, 'Cotización Empleador APVC', 'N', 8, 374), F(50, 'RUT Afiliado Voluntario', 'N', 11, 382),
  F(51, 'DV Afiliado Voluntario', 'A', 1, 393), F(52, 'Apellido Paterno Afiliado Voluntario', 'A', 30, 394), F(53, 'Apellido Materno Afiliado Voluntario', 'A', 30, 424), F(54, 'Nombres Afiliado Voluntario', 'A', 30, 454), F(55, 'Movimiento de Personal Afiliado Voluntario', 'N', 2, 484),
  F(56, 'Fecha Desde Afiliado Voluntario', 'A', 10, 486), F(57, 'Fecha Hasta Afiliado Voluntario', 'A', 10, 496), F(58, 'Código AFP Afiliado Voluntario', 'N', 2, 506), F(59, 'Monto Capitalización Voluntaria', 'N', 8, 508), F(60, 'Monto Ahorro Voluntario', 'N', 8, 516),
  F(61, 'Número de períodos de cotización', 'N', 2, 524), F(62, 'Código Ex-Caja Régimen', 'N', 4, 526), F(63, 'Tasa Cotización Ex-Caja', 'D', 5, 530), F(64, 'Renta Imponible IPS / ISL / Fonasa', 'N', 8, 535), F(65, 'Cotización Obligatoria IPS', 'N', 8, 543),
  F(66, 'Renta Imponible Desahucio', 'N', 8, 551), F(67, 'Código Ex-Caja Régimen Desahucio', 'N', 4, 559), F(68, 'Tasa Cotización Desahucio Ex-Cajas', 'D', 5, 563), F(69, 'Cotización Desahucio', 'N', 8, 568), F(70, 'Cotización Fonasa', 'N', 8, 576),
  F(71, 'Cotización Acc. Trabajo (ISL)', 'N', 8, 584), F(72, 'Bonificación Ley 15.386', 'N', 8, 592), F(73, 'Descuento por cargas familiares IPS', 'N', 8, 600), F(74, 'Bonos de Gobierno', 'N', 8, 608), F(75, 'Código Institución de Salud', 'N', 2, 616),
  F(76, 'Número de FUN', 'A', 16, 618), F(77, 'Renta Imponible Isapre', 'N', 8, 634), F(78, 'Moneda del plan pactado Isapre', 'N', 1, 642), F(79, 'Cotización Pactada', 'A', 8, 643), F(80, 'Cotización Obligatoria Isapre', 'N', 8, 651),
  F(81, 'Cotización Adicional Voluntaria', 'N', 8, 659), F(82, 'Monto GES (Futuro)', 'N', 8, 667), F(83, 'Código CCAF', 'N', 2, 675), F(84, 'Renta Imponible CCAF', 'N', 8, 677), F(85, 'Créditos Personales CCAF', 'N', 8, 685),
  F(86, 'Descuento Dental CCAF', 'N', 8, 693), F(87, 'Descuentos por Leasing', 'N', 8, 701), F(88, 'Descuentos por seguro de vida CCAF', 'N', 8, 709), F(89, 'Otros descuentos CCAF', 'N', 8, 717), F(90, 'Cotización a CCAF de no afiliados a Isapres', 'N', 8, 725),
  F(91, 'Descuento Cargas Familiares CCAF', 'N', 8, 733), F(92, 'Renta Imponible Mes Anterior a la Licencia (RIMA)', 'N', 8, 741), F(93, 'Tipo de Jornada', 'N', 8, 749), F(94, 'Cotización Expectativa de Vida', 'N', 8, 757), F(95, 'Cotización Rentabilidad Protegida', 'N', 20, 765),
  F(96, 'Código Mutualidad', 'N', 2, 785), F(97, 'Renta Imponible Mutual', 'N', 8, 787), F(98, 'Cotización Accidente del Trabajo (Mutual)', 'N', 8, 795), F(99, 'Sucursal para pago Mutual', 'N', 3, 803), F(100, 'Renta Imponible Seguro Cesantía', 'N', 8, 806),
  F(101, 'Aporte Trabajador Seguro Cesantía', 'N', 8, 814), F(102, 'Aporte Empleador Seguro Cesantía', 'N', 8, 822), F(103, 'Rut Pagadora Subsidio', 'N', 11, 830), F(104, 'DV Pagadora Subsidio', 'A', 1, 841), F(105, 'Centro de Costos', 'A', 20, 842),
];

/** Tablas de equivalencia oficiales (v101). */
export const TABLES: Record<string, Record<string, string>> = {
  SEXO: { M: 'Masculino', F: 'Femenino' },
  NACIONALIDAD: { '0': 'Chileno', '1': 'Extranjero' },
  TIPO_PAGO: { '01': 'Remuneraciones del mes', '02': 'Gratificaciones', '03': 'Bono Ley de Modernización Empresas Públicas' },
  REGIMEN: { AFP: 'AFP', INP: 'IPS (Ex-INP)', SIP: 'Sin Institución Previsional' },
  TIPO_TRABAJADOR: { '0': 'Activo (No pensionado)', '1': 'Pensionado y cotiza', '2': 'Pensionado y no cotiza o pensionado por invalidez total', '3': 'Activo desde los 65 años (nunca pensionado)', '8': 'Exento de cotizar', '9': 'Pensionado por invalidez parcial' },
  TIPO_LINEA: { '00': 'Línea principal o base', '01': 'Línea adicional', '02': 'Segundo contrato o pagos adicionales', '03': 'Movimiento de personal afiliado voluntario' },
  MOVIMIENTO: { '0': 'Sin movimiento en el mes', '1': 'Contratación a plazo indefinido', '2': 'Retiro', '3': 'Subsidios', '4': 'Permiso sin goce de sueldos', '5': 'Incorporación en el lugar de trabajo', '6': 'Accidentes del trabajo', '7': 'Contratación a plazo fijo', '8': 'Cambio contrato plazo fijo a plazo indefinido', '11': 'Otros movimientos (ausentismos)', '12': 'Reliquidación, premio o bono posterior al finiquito' },
  TRAMO: { A: 'Primer tramo', B: 'Segundo tramo', C: 'Tercer tramo', D: 'Sin derecho' },
  AFP: { '00': 'No está en AFP', '03': 'Cuprum', '05': 'Habitat', '08': 'Provida', '29': 'PlanVital', '33': 'Capital', '34': 'Modelo', '35': 'Uno' },
  SALUD: { '00': 'Sin Isapre', '01': 'Banmédica', '02': 'Consalud', '03': 'VidaTres', '04': 'Colmena', '05': 'Cruz Blanca', '07': 'Fonasa', '10': 'Nueva Masvida', '11': 'Isalud', '12': 'Fundación', '25': 'Cruz del Norte', '28': 'Esencial' },
  MONEDA_PLAN: { '1': 'Pesos', '2': 'UF' },
  CCAF: { '00': 'Sin CCAF', '01': 'Los Andes', '02': 'La Araucana', '03': 'Los Héroes', '04': '18 de Septiembre' },
  MUTUAL: { '00': 'Sin Mutual (ISL)', '01': 'Asociación Chilena de Seguridad (ACHS)', '02': 'Mutual de Seguridad CChC', '03': 'Instituto de Seguridad del Trabajo (IST)' },
  JORNADA: { '1': 'Completa', '2': 'Parcial' },
  FORMA_PAGO_APV: { '1': 'Directa', '2': 'Indirecta' },
  PAGADORA_SUBSIDIO: {
    '96572800-7': 'Banmédica', '96856780-2': 'Consalud', '96502530-8': 'Vida Tres', '76296619-0': 'Colmena', '96501450-0': 'Cruz Blanca', '96936100-0': 'Esencial', '61603000-0': 'Fonasa',
    '96504160-5': 'Nueva Masvida', '76334370-7': 'Isalud', '71235700-2': 'Fundación', '79906120-1': 'Cruz del Norte', '70360100-6': 'Asociación Chilena de Seguridad (ACHS)',
    '70285100-9': 'Mutual de Seguridad CCHC', '70015580-3': 'Instituto de Seguridad del Trabajo I.S.T', '61533000-0': 'Instituto de Seguridad Laboral I.S.L.',
  },
  APV: {
    '000': 'No cotiza APV', '003': 'Cuprum', '005': 'Habitat', '008': 'Provida', '029': 'Planvital', '033': 'Capital', '034': 'Modelo', '035': 'Uno',
    '102': 'Santander Seguros de Vida', '103': 'BCI Seguros Vida', '106': 'BICE Vida', '107': 'Zurich Chile Seguros de Vida', '111': 'Consorcio Nacional de Seguros', '116': 'Confuturo', '118': 'Seguros de Vida Sura',
    '121': 'MetLife Chile Seguros de Vida', '128': 'Augustar Seguros de Vida', '129': 'Principal Seguros de Vida Chile', '137': 'Prudential AGF', '151': 'Credicorp Capital Asset Management AGF', '204': 'BCI Asset Management AGF',
    '205': 'BICE Inversiones AGF', '208': 'BTG Pactual Chile AGF', '214': 'Principal Asset Management AGF', '215': 'Santander Asset Management AGF', '217': 'Scotia Sudamericano AGF', '225': 'Itaú AGF', '229': 'BancoEstado AGF',
    '237': 'Fintual AGF', '238': 'Focus AGF', '600': 'Zurich Chile Asset Management AGF', '213': 'Larraín Vial Corredora de Bolsa', '222': 'Banchile Corredores de Bolsa', '227': 'Corredores de Bolsa Sura',
    '228': 'BTG Pactual Chile Corredores de Bolsa', '232': 'BICE Inversiones Corredores de Bolsa', '235': 'MBI Corredores de Bolsa', '236': 'Consorcio Corredores de Bolsa', '240': 'Finanzas y Negocios Corredores de Bolsa',
    '241': 'Vector Capital Corredores de Bolsa', '242': 'Principal Agencia de Valores',
  },
};

// ── Equivalencias por nombre (sin tildes, sin mayúsculas ni prefijos institucionales) ──
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function codeByName(table: Record<string, string>, name: string | null | undefined): string | null {
  if (!name) return null;
  const n = norm(name).replace(/^(afp|isapre|caja de compensacion|ccaf|mutual de seguridad|mutual|asociacion chilena de seguridad)\s+/, '').replace(/\s+s a$/, '').replace(/ /g, '');
  if (n.length < 3) return null;
  const hit = Object.entries(table).find(([, g]) => {
    const ng = norm(g).replace(/\s+s a$/, '').replace(/ /g, '');
    const acronym = /\(([^)]+)\)/.exec(g)?.[1];
    return ng === n || (acronym !== undefined && norm(acronym).replace(/ /g, '') === n) || (n.length >= 4 && (ng.includes(n) || n.includes(ng)));
  });
  return hit ? hit[0] : null;
}

// ── RUT ───────────────────────────────────────────────────────────────────
export function splitRut(raw: string | null | undefined): { body: string; dv: string } | null {
  if (!raw) return null;
  const m = /^0*(\d{1,9})-?([\dK])$/.exec(raw.replace(/[.\s]/g, '').toUpperCase());
  if (!m) return null;
  let sum = 0, mul = 2;
  for (let i = m[1].length - 1; i >= 0; i--) { sum += Number(m[1][i]) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (sum % 11);
  const dv = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  return dv === m[2] ? { body: m[1], dv } : null;
}

// ── Formateo ──────────────────────────────────────────────────────────────
/** Texto alfabético para Previred: mayúsculas, sin tildes (la Ñ se conserva), solo caracteres representables en ANSI. */
export const alpha = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/Ñ/g, '\u0000').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\u0000/g, 'Ñ').replace(/[^A-ZÑ0-9 .,\-/'&]/g, ' ').replace(/\s+/g, ' ').trim();
export type Value = string | number | null | undefined;
export type PRecord = Record<number, Value>;

export function cellFixed(f: PField, v: Value): string {
  if (f.kind === 'N') {
    const n = v === null || v === undefined || v === '' ? 0 : Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`Campo ${f.n} (${f.name}): «${v}» no es un entero positivo`);
    const s = String(n);
    if (s.length > f.len) throw new Error(`Campo ${f.n} (${f.name}): ${s} excede ${f.len} posiciones`);
    return s.padStart(f.len, '0');
  }
  if (f.kind === 'D') {
    const n = v === null || v === undefined || v === '' ? 0 : Number(v);
    const [i, d] = n.toFixed(2).split('.');
    const s = `${i.padStart(f.len - 3, '0')},${d}`;
    if (s.length > f.len || n < 0) throw new Error(`Campo ${f.n} (${f.name}): ${n} no cabe en 99,99`);
    return s;
  }
  const s = String(v ?? '');
  if (s.length > f.len) throw new Error(`Campo ${f.n} (${f.name}): «${s}» excede ${f.len} caracteres`);
  return s.padEnd(f.len, ' ');
}
export function buildFixedLine(r: PRecord): string {
  const line = FIELDS.map((f) => cellFixed(f, r[f.n])).join('');
  if (line.length !== PREVIRED_FORMAT.lineLength) throw new Error(`Línea de ${line.length} posiciones; el formato exige ${PREVIRED_FORMAT.lineLength}`);
  return line;
}
/** Largo variable: los mismos 105 campos, separados por «;», números sin ceros a la izquierda ni blancos. */
export function buildVariableLine(r: PRecord): string {
  return FIELDS.map((f) => {
    const v = r[f.n];
    if (f.kind === 'N') return String(v === null || v === undefined || v === '' ? 0 : Number(v));
    if (f.kind === 'D') return cellFixed(f, v);
    return String(v ?? '').trim();
  }).join(';');
}
export function encodeAnsi(text: string): Buffer {
  const bad = [...text].find((ch) => ch.charCodeAt(0) > 0xff);
  if (bad) throw new Error(`Carácter no representable en ANSI: ${bad}`);
  return Buffer.from(text, 'latin1');
}

// ── Lectura (importación local de prueba) ─────────────────────────────────
export function parseFixed(buffer: Buffer): { rows: Array<Record<number, string>>; issues: string[] } {
  const text = buffer.toString('latin1');
  const issues: string[] = [];
  if (text.startsWith('ï»¿')) issues.push('El archivo tiene BOM');
  const lines = text.split(/\r\n/).filter((l, i, a) => !(i === a.length - 1 && l === ''));
  if (/[^\r]\n/.test(text)) issues.push('Fin de línea distinto de CRLF');
  const rows = lines.map((l, i) => {
    if (l.length !== PREVIRED_FORMAT.lineLength) issues.push(`Línea ${i + 1}: ${l.length} posiciones; se esperan ${PREVIRED_FORMAT.lineLength}`);
    const r: Record<number, string> = {};
    for (const f of FIELDS) r[f.n] = l.slice(f.start - 1, f.start - 1 + f.len);
    for (const f of FIELDS) if ((f.kind === 'N' && !/^\d+$/.test(r[f.n])) || (f.kind === 'D' && !/^\d{2},\d{2}$/.test(r[f.n]))) issues.push(`Línea ${i + 1}, campo ${f.n} (${f.name}): «${r[f.n]}» no es numérico`);
    return r;
  });
  if (!rows.length) issues.push('El archivo no tiene líneas');
  return { rows, issues };
}

// ── Validación de una línea (Lógica de Validación v101; tolerancia 0) ──────
export interface PIssue { level: 'ERROR' | 'ADVERTENCIA'; field: number | null; message: string }
const num = (v: Value) => (v === null || v === undefined || v === '' ? 0 : Number(v));
const DATE = /^\d{2}[-/]\d{2}[-/]\d{4}$/;
const toIso = (d: string) => `${d.slice(6, 10)}-${d.slice(3, 5)}-${d.slice(0, 2)}`;
export function validateLine(r: PRecord, ctx: { periodStart: string; periodEnd: string; employerHasCcaf: boolean; employerHasMutual: boolean }): PIssue[] {
  const out: PIssue[] = [];
  const err = (field: number | null, message: string) => out.push({ level: 'ERROR', field, message });
  const inTable = (n: number, t: string) => { const v = String(r[n] ?? ''); if (!(v in TABLES[t])) err(n, `${FIELDS[n - 1].name}: «${v}» no está en la tabla oficial`); };
  const line = String(r[14] ?? '00');
  if (!splitRut(`${r[1]}-${r[2]}`)) err(1, 'RUT o dígito verificador inválido (módulo 11)');
  if (line === '00' || line === '01') for (const n of [3, 5]) if (String(r[n] ?? '').trim().length < 2) err(n, `${FIELDS[n - 1].name}: mínimo 2 caracteres`);
  inTable(14, 'TIPO_LINEA');
  if (line === '01') return out;
  inTable(6, 'SEXO'); inTable(7, 'NACIONALIDAD'); inTable(8, 'TIPO_PAGO'); inTable(11, 'REGIMEN'); inTable(12, 'TIPO_TRABAJADOR'); inTable(18, 'TRAMO'); inTable(26, 'AFP'); inTable(75, 'SALUD'); inTable(83, 'CCAF'); inTable(96, 'MUTUAL'); inTable(93, 'JORNADA');
  if (!/^\d{6}$/.test(String(r[9] ?? ''))) err(9, 'Período desde con formato mmaaaa');
  const dias = num(r[13]);
  if (dias < 0 || dias > 30) err(13, 'Días trabajados entre 0 y 30');
  const mov = String(r[15] ?? '0');
  if (!(mov in TABLES.MOVIMIENTO)) err(15, `Movimiento de personal «${mov}» no está en la Tabla N°7`);
  if (dias === 0 && mov === '0') err(13, 'Días trabajados = 0 exige un movimiento de personal');
  const d16 = String(r[16] ?? '').trim(), d17 = String(r[17] ?? '').trim();
  if (['1', '3', '4', '5', '6', '7', '8', '11'].includes(mov)) { if (!DATE.test(d16)) err(16, 'Movimiento de personal sin fecha desde'); else if (toIso(d16) < ctx.periodStart || toIso(d16) > ctx.periodEnd) err(16, 'Fecha desde fuera del período de remuneraciones'); }
  if (['2', '3', '4', '6', '11'].includes(mov)) { if (!DATE.test(d17)) err(17, 'Movimiento de personal sin fecha hasta'); else if (toIso(d17) < ctx.periodStart) err(17, 'Fecha hasta anterior al período'); }
  if (mov === '0' && (d16 || d17)) err(16, 'Fecha de movimiento sin código de movimiento: Previred rechaza el archivo');
  if (d16 && d17 && DATE.test(d16) && DATE.test(d17) && toIso(d17) < toIso(d16)) err(17, 'Fecha hasta anterior a fecha desde');
  if (num(r[19]) > 13 || num(r[20]) > 1 || num(r[21]) > 1) err(19, 'Número de cargas fuera de rango');
  if (r[18] === 'D' && (num(r[22]) > 0 || num(r[91]) > 0)) err(18, 'Tramo D con asignación familiar');
  if (!ctx.employerHasCcaf && (num(r[23]) > 0 || num(r[24]) > 0 || num(r[91]) > 0)) err(23, 'Asignación retroactiva, reintegro o descuento de cargas sin CCAF');
  const reg = String(r[11] ?? ''), tipo = String(r[12] ?? '');
  if (reg === 'AFP') {
    if (num(r[26]) === 0) err(26, 'Régimen AFP sin código de AFP');
    if (tipo !== '2' && dias > 0 && num(r[27]) === 0 && (num(r[28]) > 0 || num(r[29]) > 0)) err(27, 'Cotización AFP o SIS con renta imponible 0');
    if (tipo !== '2' && dias > 0 && num(r[28]) === 0) err(28, 'Trabajador AFP con días trabajados y cotización obligatoria 0');
    if (dias === 0 && !['3', '6'].includes(mov) && num(r[28]) > 0) err(28, 'Cotización AFP sin días trabajados');
    if (tipo !== '0' && num(r[29]) > 0) err(29, 'SIS informado para un trabajador que no es activo (tipo 0)');
    if (!['0', '9'].includes(tipo) && (num(r[94]) > 0 || num(r[95]) > 0)) err(94, 'Cotizaciones de la Ley 21.735 solo para trabajadores activos (0) o pensionados por invalidez parcial (9)');
  } else if (num(r[27]) > 0 || num(r[28]) > 0 || num(r[29]) > 0 || num(r[94]) > 0 || num(r[95]) > 0) err(27, `Régimen ${reg}: no corresponden renta ni cotizaciones AFP, SIS ni Ley 21.735`);
  if (num(r[30]) > 0 && num(r[26]) === 0) err(30, 'Ahorro voluntario (cuenta 2) sin código de AFP');
  if ((num(r[43]) > 0 || num(r[44]) > 0) && (num(r[40]) === 0 || num(r[42]) === 0)) err(40, 'APVI con monto pero sin institución o forma de pago');
  const salud = String(r[75] ?? '');
  if (salud === '07') { if (num(r[80]) > 0) err(80, 'Fonasa con cotización obligatoria Isapre'); if (dias > 0 && num(r[70]) === 0) err(70, 'Fonasa con días trabajados y cotización 0'); }
  else if (salud !== '00') { if (dias > 0 && num(r[80]) === 0) err(80, 'Isapre con días trabajados y cotización obligatoria 0'); if (num(r[70]) > 0) err(70, 'Cotización Fonasa con institución de salud distinta de Fonasa'); if (num(r[77]) === 0 && num(r[80]) > 0) err(77, 'Cotización Isapre sin renta imponible Isapre'); }
  if (num(r[81]) > 0 && num(r[80]) === 0) err(81, 'Cotización adicional sin cotización obligatoria Isapre');
  if (ctx.employerHasCcaf && num(r[83]) === 0) err(83, 'Empresa adherida a CCAF sin código CCAF en la línea');
  if (dias > 0 && num(r[83]) > 0 && num(r[84]) === 0) err(84, 'Código CCAF con renta imponible CCAF 0');
  if (ctx.employerHasMutual) { if (num(r[96]) === 0) err(96, 'Empresa adherida a mutual sin código de mutualidad'); if (num(r[98]) > 0 && num(r[97]) === 0) err(97, 'Cotización mutual sin renta imponible'); if (num(r[71]) > 0) err(71, 'Cotización ISL con empresa adherida a mutual'); }
  else { if (num(r[98]) > 0) err(98, 'Cotización mutual con empresa sin mutual'); if (num(r[64]) > 0 && dias > 0 && num(r[71]) === 0) err(71, 'Empresa sin mutual: falta la cotización de accidentes del trabajo al ISL'); }
  if (num(r[100]) === 0 && (num(r[101]) > 0 || num(r[102]) > 0)) err(100, 'Aportes AFC con renta imponible de cesantía 0');
  if (['3', '6'].includes(mov) && num(r[92]) === 0) err(92, 'Subsidio (movimiento 3 o 6) sin RIMA');
  if (!['3', '6'].includes(mov) && num(r[92]) > 0) err(92, 'RIMA informada sin movimiento 3 o 6');
  if (num(r[103]) > 0) { const k = `${r[103]}-${r[104]}`; if (!(k in TABLES.PAGADORA_SUBSIDIO)) err(103, `Pagadora de subsidio ${k} no está en la Tabla N°20`); }
  return out;
}

/** Totales de control por institución (para la cuadratura GPR → archivo → planillas). */
export interface Totals { workers: number; lines: number; afp: Record<string, { ri: number; cot: number; sis: number; cev: number; crp: number; cuenta2: number }>; salud: Record<string, { ri: number; obligatoria: number; adicional: number }>; afc: { ri: number; trabajador: number; empleador: number }; mutual: Record<string, { ri: number; cot: number }>; isl: number; ccaf: Record<string, { ri: number; cotizacion: number; asigFamiliar: number; creditos: number }>; apv: number; asigFamiliar: number }
export function totalsOf(lines: PRecord[]): Totals {
  const t: Totals = { workers: 0, lines: lines.length, afp: {}, salud: {}, afc: { ri: 0, trabajador: 0, empleador: 0 }, mutual: {}, isl: 0, ccaf: {}, apv: 0, asigFamiliar: 0 };
  const ruts = new Set<string>();
  for (const r of lines) {
    ruts.add(String(r[1]));
    const a = String(r[26] ?? '00'); if (a !== '00') { const x = (t.afp[a] ??= { ri: 0, cot: 0, sis: 0, cev: 0, crp: 0, cuenta2: 0 }); x.ri += num(r[27]); x.cot += num(r[28]); x.sis += num(r[29]); x.cev += num(r[94]); x.crp += num(r[95]); x.cuenta2 += num(r[30]); }
    const s = String(r[75] ?? '00'); if (s !== '00') { const x = (t.salud[s] ??= { ri: 0, obligatoria: 0, adicional: 0 }); x.ri += s === '07' ? num(r[64]) : num(r[77]); x.obligatoria += s === '07' ? num(r[70]) : num(r[80]); x.adicional += num(r[81]); }
    t.afc.ri += num(r[100]); t.afc.trabajador += num(r[101]); t.afc.empleador += num(r[102]);
    const m = String(r[96] ?? '00'); if (m !== '00') { const x = (t.mutual[m] ??= { ri: 0, cot: 0 }); x.ri += num(r[97]); x.cot += num(r[98]); }
    t.isl += num(r[71]);
    const c = String(r[83] ?? '00'); if (c !== '00') { const x = (t.ccaf[c] ??= { ri: 0, cotizacion: 0, asigFamiliar: 0, creditos: 0 }); x.ri += num(r[84]); x.cotizacion += num(r[90]); x.asigFamiliar += num(r[91]); x.creditos += num(r[85]); }
    t.apv += num(r[43]) + num(r[44]) + num(r[48]) + num(r[49]);
    t.asigFamiliar += num(r[22]) + num(r[23]);
  }
  t.workers = ruts.size;
  return t;
}
