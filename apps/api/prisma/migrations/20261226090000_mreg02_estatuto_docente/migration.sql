-- MREG-02 — Estatuto Docente (DFL N° 1 de 1996, Ley 19.070), según el texto vigente (versión LeyChile 2026-08-12).
-- Aditiva. Solo reglas verificadas en el texto oficial; lo no verificable queda POR_DEFINIR. El régimen
-- sigue PREPARADO: la formalización exige instrumentos y plantillas aún no definidos.

INSERT INTO "RegimeLegalSource" ("code", "norm", "article", "url", "textVersion", "validationStatus", "summary", "verifiedAt") VALUES
 ('ED_ART5',  'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 5', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Funciones de los profesionales de la educación: docente, docente-directiva y técnico-pedagógicas.', '2026-11-18'),
 ('ED_ART25', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 25', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Incorporación a la dotación como titulares (concurso público o art. 28 bis) o contratados (labores transitorias, experimentales, optativas, especiales o de reemplazo de titulares; concurso o proceso de selección transparente, objetivo y público).', '2026-11-18'),
 ('ED_ART26', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 26', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Las horas de docentes contratados no pueden exceder el 20% de las horas de la dotación, salvo falta de postulantes o de cumplimiento de requisitos en los concursos.', '2026-11-18'),
 ('ED_ART29', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 29', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Sector municipal: designación por decreto alcaldicio o contrato de trabajo, con empleador, nombre y RUN, fecha de ingreso, tipo de funciones, horas cronológicas semanales, jornada, nivel o modalidad de enseñanza y calidad y período de vigencia.', '2026-11-18'),
 ('ED_ART68', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 68', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Jornada en horas cronológicas semanales; no excede de 44 horas para un mismo empleador.', '2026-11-18'),
 ('ED_ART69', 'DFL N° 1 de 1996 (Estatuto Docente)', 'arts. 69 y 80', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Docencia de aula hasta 28 horas 30 minutos (excluidos recreos) con jornada de 44 horas; proporcional si la jornada es inferior.', '2026-11-18'),
 ('ED_ART78', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 78', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Sector particular (incluido el particular subvencionado) y establecimientos del DL 3.166: relaciones de derecho privado regidas por el Código del Trabajo en lo no previsto en el Título IV.', '2026-11-18'),
 ('ED_ART79', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 79', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Contrato del sector particular: labores docentes, jornada semanal diferenciando docencia de aula, lugar y horario, y duración de plazo fijo (un año laboral docente), indefinido o de reemplazo (nombre del docente reemplazado y causa de su ausencia).', '2026-11-18'),
 ('ED_ART80', 'DFL N° 1 de 1996 (Estatuto Docente)', 'art. 80', 'https://www.bcn.cl/leychile/navegar?idNorma=60439', '2026-08-12', 'VERIFICADO_TEXTO', 'Sector particular: jornada no superior a 44 horas cronológicas por empleador; docencia de aula hasta 28 horas 30 minutos, proporcional.', '2026-11-18'),
 ('L21040_ART47', 'Ley N° 21.040 (Sistema de Educación Pública)', 'art. 47', 'https://www.bcn.cl/leychile/navegar?idNorma=1111237', '2026-07-01', 'VERIFICADO_TEXTO', 'En los establecimientos de los Servicios Locales, los profesionales de la educación se rigen por el Estatuto Docente y los asistentes de la educación por la Ley 21.109.', '2026-11-18');

UPDATE "ContractRegimeProfile"
SET "sourceCode" = 'ED_ART5',
    "employerNatures" = ARRAY['MUNICIPALIDAD', 'CORPORACION_MUNICIPAL', 'SLEP', 'PARTICULAR_SUBVENCIONADO', 'ADMINISTRACION_DELEGADA'],
    "description" = 'Profesionales de la educación (funciones docente, docente-directiva y técnico-pedagógicas). Sector municipal y Servicios Locales: titulares o contratados (Título III). Sector particular subvencionado y DL 3.166: contrato de plazo fijo, indefinido o de reemplazo (Título IV).',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'ED';

-- Contrato de reemplazo del sector particular (art. 79 letra d).
INSERT INTO "ContractType" ("id", "code", "name", "laborRegimeId", "requiresEndDate", "allowsExtension", "allowsIndefiniteConversion", "payrollRelevant", "isActive", "updatedAt")
SELECT gen_random_uuid()::text, 'REEMPLAZO', 'Contrato de reemplazo (particular subvencionado)', r."id", FALSE, FALSE, FALSE, TRUE, TRUE, CURRENT_TIMESTAMP
FROM "LaborRegime" r WHERE r."code" = 'LEY_19070'
  AND NOT EXISTS (SELECT 1 FROM "ContractType" t WHERE t."laborRegimeId" = r."id" AND t."code" = 'REEMPLAZO');

INSERT INTO "ContractRegimeModality" ("profileId", "contractTypeId", "employerNatures", "requiresEndDate", "requiresReplacement", "causeOptions", "durationNote", "staffingShareMaxPct", "sourceCode", "validationStatus", "sequence")
SELECT p."id", t."id", m.natures, m.reqend, m.reqrep, m.causes, m.note, m.share, m.src, 'VERIFICADO_TEXTO', m.seq
FROM "ContractRegimeProfile" p
JOIN "ContractType" t ON t."laborRegimeId" = p."laborRegimeId"
JOIN (VALUES
  ('TITULAR',    ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP'], FALSE, FALSE, NULL::text[], 'Ingreso a la dotación previo concurso público de antecedentes (o art. 28 bis).', NULL::numeric, 'ED_ART25', 10),
  ('CONTRATA',   ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP'], TRUE,  FALSE, ARRAY['TRANSITORIA','EXPERIMENTAL','OPTATIVA','ESPECIAL','REEMPLAZO_TITULAR'], 'Labores transitorias, experimentales, optativas, especiales o de reemplazo de titulares; período de vigencia en el instrumento (art. 29).', 20, 'ED_ART25', 20),
  ('INDEFINIDO', ARRAY['PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], FALSE, FALSE, NULL, 'Contrato de plazo indefinido (art. 79 letra d).', NULL, 'ED_ART79', 30),
  ('PLAZO_FIJO', ARRAY['PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], TRUE,  FALSE, NULL, 'Duración de un año laboral docente, renovable conforme al Código del Trabajo (art. 79 letra d).', NULL, 'ED_ART79', 40),
  ('REEMPLAZO',  ARRAY['PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], FALSE, TRUE,  NULL, 'Suple transitoriamente a otro docente con contrato vigente; dura el período de ausencia, salvo estipulación en contrario (art. 79 letra d).', NULL, 'ED_ART79', 50)
) AS m(code, natures, reqend, reqrep, causes, note, share, src, seq) ON m.code = t."code"
WHERE p."code" = 'ED';

INSERT INTO "ContractRegimeRule" ("profileId", "code", "kind", "valueMin", "valueMax", "description", "sourceCode", "validationStatus")
SELECT p."id", r.code, r.kind, r.vmin, r.vmax, r.descr, r.src, 'VERIFICADO_TEXTO'
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('JORNADA_MAX_44', 'MAX_WEEKLY_HOURS', NULL::numeric, 44::numeric, 'Hasta 44 horas cronológicas semanales para un mismo empleador (arts. 68 y 80).', 'ED_ART68'),
  ('AULA_MAX_28_5',  'MAX_TEACHING_HOURS_PER_44', NULL, 28.5, 'Docencia de aula hasta 28 h 30 min con 44 horas; proporcional a la jornada (arts. 69 y 80).', 'ED_ART69')
) AS r(code, kind, vmin, vmax, descr, src)
WHERE p."code" = 'ED';

-- Campos: exigencias con fundamento verificado. Los datos operativos de GPR (posición, centro de costo)
-- se exigen igual que en el núcleo contractual.
UPDATE "ContractRegimeField" f SET "requirement" = u.req, "sourceCode" = u.src, "note" = u.note
FROM "ContractRegimeProfile" p, (VALUES
  ('CATEGORIA',          'OBLIGATORIO', 'ED_ART5',  'Función del profesional: docente, docente-directiva o técnico-pedagógica'),
  ('FUNCION_DOCENTE',    'OBLIGATORIO', 'ED_ART5',  'Tipo de funciones (art. 29)'),
  ('MODALIDAD',          'OBLIGATORIO', 'ED_ART25', 'Titular o contratado (municipal y SLEP); plazo fijo, indefinido o reemplazo (particular)'),
  ('JORNADA',            'OBLIGATORIO', 'ED_ART29', 'Horas cronológicas semanales; hasta 44 por empleador'),
  ('HORAS_AULA',         'CONDICIONAL', 'ED_ART79', 'Sector particular: el contrato diferencia la docencia de aula; tope proporcional de 28 h 30 min por 44 h'),
  ('FECHA_INICIO',       'OBLIGATORIO', 'ED_ART29', 'Fecha de ingreso'),
  ('FECHA_TERMINO',      'CONDICIONAL', 'ED_ART29', 'Período de vigencia de la contrata o del plazo fijo'),
  ('INSTRUMENTO',        'OBLIGATORIO', 'ED_ART29', 'Decreto alcaldicio o contrato de trabajo, según el empleador'),
  ('ESTABLECIMIENTO_EDUCACIONAL', 'CONDICIONAL', 'ED_ART79', 'Lugar de prestación de servicios'),
  ('CARGO_POSICION',     'OBLIGATORIO', NULL, 'Dato operativo de GPR (núcleo contractual)'),
  ('CENTRO_COSTO',       'OBLIGATORIO', NULL, 'Dato operativo de GPR (núcleo contractual)'),
  ('FECHA_EFECTIVA',     'OBLIGATORIO', NULL, 'Regla transversal de GPR'),
  ('MOTIVO',             'OPCIONAL',    NULL, NULL)
) AS u(code, req, src, note)
WHERE f."profileId" = p."id" AND p."code" = 'ED' AND f."fieldCode" = u.code;

INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sourceCode", "sequence")
SELECT p."id", n.g, n.gl, n.code, n.label, 'ESPECIFICO', n.req, n.storage, n.opts, n.note, n.src, n.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('FUNCION',   'Función docente',   'NIVEL_MODALIDAD_ENSENANZA', 'Nivel o modalidad de enseñanza', 'CONDICIONAL', 'ContractHiringDraft.data', NULL, 'Cuando corresponda (art. 29)', 'ED_ART29', 215),
  ('CALIDAD',   'Calidad de vinculación', 'CAUSAL_CONTRATA',      'Causal de la contrata',          'CONDICIONAL', 'ContractHiringDraft.data', 'Modality:causeOptions', 'Contratados: transitoria, experimental, optativa, especial o de reemplazo de titular', 'ED_ART25', 216),
  ('CALIDAD',   'Calidad de vinculación', 'PERSONA_REEMPLAZADA',  'Docente reemplazado',            'CONDICIONAL', 'Contract.replacesContractId', NULL, 'Contrato de reemplazo: nombre del docente que se reemplaza', 'ED_ART79', 217),
  ('CALIDAD',   'Calidad de vinculación', 'CAUSA_AUSENCIA',       'Causa de la ausencia',           'CONDICIONAL', 'Contract.coverageReason', NULL, 'Contrato de reemplazo', 'ED_ART79', 218),
  ('FUNCION',   'Función docente',   'DESCRIPCION_LABORES',       'Descripción de las labores docentes', 'CONDICIONAL', 'ContractHiringDraft.data', NULL, 'Sector particular (art. 79 letra a)', 'ED_ART79', 219),
  ('JORNADA',   'Jornada y horas',   'LUGAR_HORARIO',             'Lugar y horario de prestación',  'CONDICIONAL', 'ContractHiringDraft.data', NULL, 'Sector particular (art. 79 letra c)', 'ED_ART79', 221)
) AS n(g, gl, code, label, req, storage, opts, note, src, seq)
WHERE p."code" = 'ED';

-- Instrumentos: fundamento verificado; las plantillas siguen por definir (no se emiten documentos).
UPDATE "ContractRegimeInstrument" i SET "sourceCode" = 'ED_ART29', "employerNatures" = ARRAY['CORPORACION_MUNICIPAL','PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], "documentType" = 'CONTRATO', "name" = 'Contrato de trabajo'
FROM "ContractRegimeProfile" p WHERE i."profileId" = p."id" AND p."code" = 'ED' AND i."code" = 'CONTRATO';

INSERT INTO "ContractRegimeInstrument" ("profileId", "code", "name", "status", "sequence", "sourceCode", "employerNatures", "documentType", "signatureMode")
SELECT p."id", 'DECRETO_ALCALDICIO', 'Decreto alcaldicio de designación o contratación', 'POR_DEFINIR', 15, 'ED_ART29', ARRAY['MUNICIPALIDAD'], 'DECRETO', 'SEGUN_NORMATIVA'
FROM "ContractRegimeProfile" p WHERE p."code" = 'ED';

INSERT INTO "ContractRegimeRequirement" ("profileId", "code", "label", "kind", "modalityCode", "employerNatures", "sourceCode", "sequence")
SELECT p."id", r.code, r.label, r.kind, r.modality, r.natures, r.src, r.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('CONCURSO_PUBLICO', 'Concurso público de antecedentes (o titularidad por art. 28 bis)', 'PROCEDIMIENTO', 'TITULAR', ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP'], 'ED_ART25', 10),
  ('SELECCION_CONTRATA', 'Concurso público o proceso de reclutamiento y selección transparente, objetivo y público', 'PROCEDIMIENTO', 'CONTRATA', ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP'], 'ED_ART25', 20),
  ('TOPE_CONTRATADOS', 'Horas de contratados dentro del 20% de la dotación (o excepción del art. 26)', 'VERIFICACION', 'CONTRATA', ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','SLEP'], 'ED_ART26', 30)
) AS r(code, label, kind, modality, natures, src, seq)
WHERE p."code" = 'ED';

-- MREG-05: horas de docencia de aula por contrato y Fecha Efectiva en la Clase de Datos CTR.
INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "referenceEntity", "required", "minValue", "maxValue", "maxLength", "allowedValues", "effectiveFrom", "updatedAt") VALUES
  ('pdi_ctr_horas_aula', 'CTR.HORAS_AULA', 'pdc_ctr', 'Horas de docencia de aula (Estatuto Docente, arts. 69 y 80)', 'Desde el perfil docente del contrato, con su Fecha Efectiva', 'DECIMAL', 'CONTRACT', 'COMMON', 'JORNADA', NULL, false, 0, 44, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
