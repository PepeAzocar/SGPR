/**
 * LM-2 — Reglas de determinación de la entidad pagadora de una licencia médica.
 *
 * Mantiene separados cuatro conceptos: institución de salud del trabajador, entidad que
 * tramita/autoriza la licencia, entidad pagadora del subsidio y responsable del pago de las
 * remuneraciones durante el reposo. Solo se aplican reglas contrastadas con fuentes oficiales
 * (SUSESO, Ley 16.744); todo lo demás queda como antecedente faltante o excepción y exige
 * resolución autorizada. La versión del conjunto se guarda en cada licencia.
 */
export const PAYER_RULESET = 'LM-PAGADOR-2026.1';

/** Tipos de licencia de origen laboral (seguro de la Ley 16.744). */
const WORK_ORIGIN = new Set(['TIPO_5', 'TIPO_6']);
/** Tipos de origen común: los tramita la institución de salud del trabajador. */
const COMMON_ORIGIN = new Set(['TIPO_1', 'TIPO_2', 'TIPO_3', 'TIPO_4', 'TIPO_7']);
/**
 * Regímenes del sector público en que el funcionario mantiene su remuneración y el empleador
 * recupera el subsidio. Los demás regímenes no estatutarios (Estatuto Docente, asistentes de la
 * educación, Ley 21.109, «Otro») pueden aplicarse a empleadores públicos o privados y no se
 * infieren: requieren resolución.
 */
const PUBLIC_CONTINUITY = new Set(['ESTATUTO_ADMINISTRATIVO', 'ESTATUTO_MUNICIPAL', 'LEY_19378']);

export type DeterminationInput = {
  leaveTypeCode: string;
  regime: { code: string; name: string; engineRegime: string | null } | null;
  health: { id: string; name: string; type: 'FONASA' | 'ISAPRE' } | null;
  ccaf: { status: 'AFILIADA' | 'SIN_AFILIACION'; id: string | null; name: string | null } | null;
  accident: { status: 'MUTUAL' | 'ISL' | 'ADMINISTRACION_DELEGADA'; id: string | null; name: string | null } | null;
};
type Party = { type: string; name: string } | null;
export type Determination = {
  ruleset: string;
  status: 'DETERMINADA' | 'REQUIERE_RESOLUCION';
  origin: 'LABORAL' | 'COMUN' | null;
  processing: Party;
  payer: Party;
  remuneration: { type: 'SUBSIDIO' | 'EMPLEADOR'; name: string } | null;
  rules: { code: string; basis: string }[];
  missing: string[];
  exceptions: string[];
};

export function determinePayer(i: DeterminationInput): Determination {
  const rules: Determination['rules'] = [], missing: string[] = [], exceptions: string[] = [];
  let processing: Party = null, payer: Party = null, remuneration: Determination['remuneration'] = null;
  const origin = WORK_ORIGIN.has(i.leaveTypeCode) ? 'LABORAL' : COMMON_ORIGIN.has(i.leaveTypeCode) ? 'COMUN' : null;

  if (origin === 'LABORAL') {
    if (!i.accident) missing.push('Organismo administrador de la Ley 16.744 del empleador vigente al inicio del reposo');
    else if (i.accident.status === 'ADMINISTRACION_DELEGADA') exceptions.push('Empleador con administración delegada del seguro de la Ley 16.744');
    else {
      const party = i.accident.status === 'MUTUAL' ? { type: 'MUTUAL', name: i.accident.name ?? 'Mutualidad' } : { type: 'ISL', name: 'Instituto de Seguridad Laboral' };
      processing = party; payer = party;
      rules.push({ code: 'L16744', basis: 'Ley 16.744: la licencia de origen laboral la resuelve y la paga el organismo administrador al que está adherido el empleador (no la institución de salud).' });
    }
  } else if (origin === 'COMUN') {
    if (!i.health) missing.push('Institución de salud (FONASA/ISAPRE) del colaborador vigente al inicio del reposo');
    else if (i.health.type === 'ISAPRE') {
      processing = { type: 'ISAPRE', name: i.health.name }; payer = { type: 'ISAPRE', name: i.health.name };
      rules.push({ code: 'ISAPRE', basis: 'DFL 44 de 1978 y Compendio SUSESO: afiliado a ISAPRE: la ISAPRE autoriza y paga el subsidio, sin intervención de la CCAF.' });
    } else {
      processing = { type: 'COMPIN', name: 'COMPIN' };
      if (!i.ccaf) missing.push('Afiliación del empleador a CCAF (o declaración de no afiliación) vigente al inicio del reposo');
      else if (i.ccaf.status === 'AFILIADA') {
        payer = { type: 'CCAF', name: i.ccaf.name ?? 'CCAF' };
        rules.push({ code: 'FONASA_CCAF', basis: 'DFL 44 de 1978 y Compendio SUSESO: afiliado a FONASA con empleador afiliado a CCAF: autoriza la COMPIN y paga la CCAF.' });
      } else {
        payer = { type: 'COMPIN', name: 'COMPIN' };
        rules.push({ code: 'FONASA_COMPIN', basis: 'DFL 44 de 1978 y Compendio SUSESO: afiliado a FONASA con empleador no afiliado a CCAF: autoriza y paga la COMPIN.' });
      }
    }
  } else exceptions.push(`Tipo de licencia ${i.leaveTypeCode} sin regla de determinación`);

  const code = i.regime?.code ?? null;
  if (!i.regime) missing.push('Régimen jurídico del contrato vigente al inicio del reposo');
  else if (code === 'HONORARIOS' || i.regime.engineRegime === 'HONORARIOS') exceptions.push('Prestación de servicios a honorarios: no existe relación laboral dependiente con el empleador');
  else if (code === 'CODIGO_TRABAJO') {
    remuneration = { type: 'SUBSIDIO', name: 'Subsidio de la entidad pagadora' };
    rules.push({ code: 'REM_CT', basis: 'Código del Trabajo: durante el reposo el subsidio reemplaza la remuneración. Los días sin subsidio y las políticas de la empresa se definen aparte (no se presume costo del empleador).' });
  } else if (code && PUBLIC_CONTINUITY.has(code)) {
    remuneration = { type: 'EMPLEADOR', name: 'Empleador (mantiene la remuneración)' };
    rules.push({ code: 'REM_PUBLICO', basis: `${i.regime.name}: el funcionario mantiene su remuneración y el empleador recupera el subsidio de la entidad pagadora (SUSESO).` });
  } else exceptions.push(`Régimen ${i.regime.name}: sin regla verificada sobre el pago de remuneraciones durante el reposo`);

  return { ruleset: PAYER_RULESET, status: missing.length || exceptions.length || !payer || !remuneration ? 'REQUIERE_RESOLUCION' : 'DETERMINADA', origin, processing, payer, remuneration, rules, missing, exceptions };
}
