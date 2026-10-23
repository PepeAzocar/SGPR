/**
 * LM-2 — Reglas de determinación de la entidad pagadora de una licencia médica.
 *
 * Mantiene separados cuatro conceptos: institución de salud del trabajador, entidad que
 * tramita/autoriza la licencia, entidad pagadora del subsidio y responsable del pago de las
 * remuneraciones durante el reposo. Solo se aplican reglas contrastadas con fuentes oficiales
 * (SUSESO, Ley 16.744); todo lo demás queda como antecedente faltante o excepción y exige
 * resolución autorizada. La versión del conjunto se guarda en cada licencia.
 */
export const PAYER_RULESET = 'LM-PAGADOR-2026.2';

/** Tipos de licencia de origen laboral (seguro de la Ley 16.744). */
const WORK_ORIGIN = new Set(['TIPO_5', 'TIPO_6']);
/** Tipos de origen común: los tramita la institución de salud del trabajador. */
const COMMON_ORIGIN = new Set(['TIPO_1', 'TIPO_2', 'TIPO_3', 'TIPO_4', 'TIPO_7']);
const MUNICIPAL = ['MUNICIPALIDAD', 'CORPORACION_MUNICIPAL'];
type RemunerationRule = { code: string; natures: string[] | null; type: 'SUBSIDIO' | 'EMPLEADOR'; basis: string };
/**
 * Tratamiento remuneracional por régimen jurídico y naturaleza del empleador. Solo reglas con
 * respaldo normativo; una combinación no listada (p. ej. docente de SLEP, asistente de
 * establecimiento particular subvencionado) queda pendiente de resolución autorizada.
 */
const REMUNERATION_RULES: Record<string, RemunerationRule[]> = {
  CODIGO_TRABAJO: [{ code: 'REM_CT', natures: null, type: 'SUBSIDIO', basis: 'Código del Trabajo y DFL 44 de 1978: durante el reposo el subsidio reemplaza la remuneración. Los días sin subsidio y las políticas de la empresa se definen aparte (no se presume costo del empleador).' }],
  ESTATUTO_ADMINISTRATIVO: [{ code: 'REM_EA', natures: ['SERVICIO_PUBLICO'], type: 'EMPLEADOR', basis: 'Ley 18.834 (Estatuto Administrativo): el funcionario conserva sus remuneraciones durante la licencia; el empleador recupera el subsidio de la entidad pagadora (SUSESO).' }],
  ESTATUTO_MUNICIPAL: [{ code: 'REM_18883', natures: ['MUNICIPALIDAD'], type: 'EMPLEADOR', basis: 'Ley 18.883, art. 110: durante la licencia el funcionario municipal continúa gozando del total de sus remuneraciones.' }],
  LEY_19378: [{ code: 'REM_APS', natures: MUNICIPAL, type: 'EMPLEADOR', basis: 'Ley 19.378, arts. 4, 19 y 48 (supletoria Ley 18.883, art. 110): el personal de atención primaria municipal conserva su remuneración total; no percibe subsidio (SUSESO).' }],
  LEY_19070: [
    { code: 'REM_DOCENTE_MUNICIPAL', natures: MUNICIPAL, type: 'EMPLEADOR', basis: 'Ley 19.070 (DFL 1 de 1997), art. 38: el profesional de la educación del sector municipal continúa gozando del total de sus remuneraciones; la municipalidad o corporación recupera el equivalente al subsidio (Ley 19.117).' },
    { code: 'REM_DOCENTE_PS', natures: ['PARTICULAR_SUBVENCIONADO'], type: 'SUBSIDIO', basis: 'Estatuto Docente sin norma de pago durante la licencia en el sector particular subvencionado: rige el DFL 44 de 1978 (subsidio); el empleador no paga remuneración salvo pacto contractual (Dirección del Trabajo).' },
  ],
  LEY_19464: [{ code: 'REM_ASISTENTE_MUNICIPAL', natures: MUNICIPAL, type: 'EMPLEADOR', basis: 'Ley 19.464, art. 4 (remite a Ley 18.883, art. 110): el asistente de establecimiento municipal o de corporación municipal conserva su remuneración, pagada por el empleador, aunque este no reciba el subsidio (SUSESO).' }],
  LEY_21109: [{ code: 'REM_ASISTENTE_SLEP', natures: ['SLEP'], type: 'EMPLEADOR', basis: 'Ley 21.109, art. 29: durante la licencia el asistente de la educación pública percibe la totalidad de sus remuneraciones.' }],
};

export type DeterminationInput = {
  leaveTypeCode: string;
  regime: { code: string; name: string; engineRegime: string | null } | null;
  /** Naturaleza jurídica del empleador (LegalEntity.employerNature o perfil APS); null = no informada. */
  employerNature?: string | null;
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
  else if (code === 'HONORARIOS' || i.regime.engineRegime === 'HONORARIOS') exceptions.push('Prestación de servicios a honorarios: el contratante no paga remuneración; la cobertura del subsidio debe evaluarse como trabajador independiente');
  else {
    const options = REMUNERATION_RULES[code ?? ''] ?? null;
    const rule = options?.find((r) => r.natures === null || (i.employerNature != null && r.natures.includes(i.employerNature)));
    if (rule) {
      remuneration = rule.type === 'SUBSIDIO' ? { type: 'SUBSIDIO', name: 'Subsidio de la entidad pagadora' } : { type: 'EMPLEADOR', name: 'Empleador (mantiene la remuneración)' };
      rules.push({ code: rule.code, basis: rule.basis });
    } else if (options && !i.employerNature) missing.push(`Naturaleza jurídica del empleador (necesaria para ${i.regime.name})`);
    else exceptions.push(`Régimen ${i.regime.name}${i.employerNature ? ` con empleador ${i.employerNature}` : ''}: sin regla verificada sobre el pago de remuneraciones durante el reposo`);
  }

  return { ruleset: PAYER_RULESET, status: missing.length || exceptions.length || !payer || !remuneration ? 'REQUIERE_RESOLUCION' : 'DETERMINADA', origin, processing, payer, remuneration, rules, missing, exceptions };
}
