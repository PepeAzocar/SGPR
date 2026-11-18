-- MREG-03 — Atención Primaria de Salud Municipal (Ley 19.378), según el texto vigente en LeyChile.
-- Corrige el catálogo de modalidades (la ley distingue contrato indefinido, a plazo fijo y de reemplazo,
-- art. 14) y permite versionar el perfil APS (antes una restricción única impedía la segunda versión).
-- No asigna niveles ni remuneraciones. El régimen sigue PREPARADO.

INSERT INTO "RegimeLegalSource" ("code", "norm", "article", "url", "textVersion", "validationStatus", "summary", "verifiedAt") VALUES
 ('APS_ART2',  'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 2', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Entidades administradoras de salud municipal: municipalidades o instituciones privadas sin fines de lucro a las que la municipalidad entregó la administración.', '2026-11-18'),
 ('APS_ART5',  'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 5', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Categorías funcionarias a) a f): médicos y afines; otros profesionales; técnicos de nivel superior; técnicos de salud; administrativos de salud; auxiliares de servicios de salud.', '2026-11-18'),
 ('APS_ART13', 'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 13', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Requisitos de ingreso a la dotación: ciudadanía (excepciones), ley de reclutamiento, salud compatible, requisitos de los arts. 6 a 9, no estar inhabilitado ni condenado, no haber cesado por calificación deficiente o medida disciplinaria (salvo 5 años).', '2026-11-18'),
 ('APS_ART14', 'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 14', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Contrato indefinido (previo concurso público) o a plazo fijo (tareas por períodos iguales o inferiores a un año calendario; hasta 20% de las horas de la dotación, sin contar reemplazos). Reemplazo: trabajador no funcionario, solo mientras dure la ausencia por impedimento, enfermedad o ausencia autorizada, sin exceder la vigencia del contrato del reemplazado.', '2026-11-18'),
 ('APS_ART15', 'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 15', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Jornada ordinaria de 44 horas semanales; jornada parcial proporcional; para las categorías d), e) y f) la jornada parcial no puede ser inferior a 22 horas semanales.', '2026-11-18'),
 ('APS_ART37', 'Ley N° 19.378 (Estatuto de Atención Primaria de Salud Municipal)', 'art. 37', 'https://www.bcn.cl/leychile/navegar?idNorma=30745', '2016-01-22', 'VERIFICADO_TEXTO', 'Carrera funcionaria: 15 niveles por categoría, ordenados ascendentemente desde el nivel 15; todo funcionario está clasificado en un nivel.', '2026-11-18');

UPDATE "ContractRegimeProfile"
SET "sourceCode" = 'APS_ART2', "employerNatures" = ARRAY['MUNICIPALIDAD', 'CORPORACION_MUNICIPAL'],
    "description" = 'Personal de atención primaria de salud municipal (Ley 19.378): categorías funcionarias a) a f), 15 niveles de carrera; contrato indefinido, a plazo fijo o de reemplazo.',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'APS';

-- Modalidades de la ley (art. 14).
INSERT INTO "ContractType" ("id", "code", "name", "laborRegimeId", "requiresEndDate", "allowsExtension", "allowsIndefiniteConversion", "payrollRelevant", "isActive", "updatedAt")
SELECT gen_random_uuid()::text, t.code, t.name, r."id", t.reqend, FALSE, FALSE, TRUE, TRUE, CURRENT_TIMESTAMP
FROM "LaborRegime" r
CROSS JOIN (VALUES ('INDEFINIDO', 'Contrato indefinido', FALSE), ('PLAZO_FIJO', 'Contrato a plazo fijo', TRUE), ('REEMPLAZO', 'Contrato de reemplazo', FALSE)) AS t(code, name, reqend)
WHERE r."code" = 'LEY_19378'
  AND NOT EXISTS (SELECT 1 FROM "ContractType" x WHERE x."laborRegimeId" = r."id" AND x."code" = t.code);

-- TITULAR / CONTRATA / SUPLENTE no son modalidades de la Ley 19.378: se desactivan si nada las usa.
UPDATE "ContractType" t SET "isActive" = FALSE, "updatedAt" = CURRENT_TIMESTAMP
FROM "LaborRegime" r
WHERE t."laborRegimeId" = r."id" AND r."code" = 'LEY_19378' AND t."code" IN ('TITULAR', 'CONTRATA', 'SUPLENTE')
  AND NOT EXISTS (SELECT 1 FROM "Contract" c WHERE c."contractTypeId" = t."id")
  AND NOT EXISTS (SELECT 1 FROM "ContractMatrix" m WHERE m."contractTypeId" = t."id");

INSERT INTO "ContractRegimeModality" ("profileId", "contractTypeId", "employerNatures", "requiresEndDate", "requiresReplacement", "causeOptions", "durationNote", "staffingShareMaxPct", "sourceCode", "validationStatus", "sequence")
SELECT p."id", t."id", ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL'], m.reqend, m.reqrep, m.causes, m.note, m.share, 'APS_ART14', 'VERIFICADO_TEXTO', m.seq
FROM "ContractRegimeProfile" p
JOIN "ContractType" t ON t."laborRegimeId" = p."laborRegimeId" AND t."isActive"
JOIN (VALUES
  ('INDEFINIDO', FALSE, FALSE, NULL::text[], 'Ingreso previo concurso público de antecedentes.', NULL::numeric, 10),
  ('PLAZO_FIJO', TRUE,  FALSE, NULL, 'Tareas por períodos iguales o inferiores a un año calendario; la remuneración se asimila a los niveles del personal indefinido (art. 40).', 20, 20),
  ('REEMPLAZO',  FALSE, TRUE,  ARRAY['IMPEDIMENTO','ENFERMEDAD','AUSENCIA_AUTORIZADA'], 'Solo mientras dure la ausencia del reemplazado y sin exceder la vigencia de su contrato; no cuenta para el 20% del plazo fijo.', NULL, 30)
) AS m(code, reqend, reqrep, causes, note, share, seq) ON m.code = t."code"
WHERE p."code" = 'APS';

INSERT INTO "ContractRegimeRule" ("profileId", "code", "kind", "valueMin", "valueMax", "categories", "description", "sourceCode", "validationStatus")
SELECT p."id", r.code, r.kind, r.vmin, r.vmax, r.cats, r.descr, r.src, 'VERIFICADO_TEXTO'
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('JORNADA_MAX_44',  'MAX_WEEKLY_HOURS',    NULL::numeric, 44::numeric, NULL::text[], 'Jornada ordinaria de 44 horas semanales (art. 15).', 'APS_ART15'),
  ('PARCIAL_MIN_22',  'MIN_PART_TIME_HOURS', 22, NULL, ARRAY['D','E','F'], 'Jornada parcial no inferior a 22 horas para las categorías d), e) y f) (art. 15).', 'APS_ART15'),
  ('NIVEL_1_15',      'LEVEL_RANGE',         1, 15, NULL, 'Quince niveles de carrera por categoría (art. 37).', 'APS_ART37')
) AS r(code, kind, vmin, vmax, cats, descr, src)
WHERE p."code" = 'APS';

UPDATE "ContractRegimeField" f SET "requirement" = u.req, "sourceCode" = u.src, "note" = u.note
FROM "ContractRegimeProfile" p, (VALUES
  ('CATEGORIA_FUNCIONARIA', 'OBLIGATORIO', 'APS_ART5',  'Categoría a) a f); distinta del estamento y del cargo'),
  ('NIVEL',                 'OBLIGATORIO', 'APS_ART37', 'Nivel 1 a 15 de la carrera funcionaria; no se asigna automáticamente'),
  ('JORNADA',               'OBLIGATORIO', 'APS_ART15', '44 horas; parcial: categorías D, E y F con mínimo 22 horas'),
  ('MODALIDAD',             'OBLIGATORIO', 'APS_ART14', 'Indefinido, plazo fijo o reemplazo'),
  ('FECHA_INICIO',          'OBLIGATORIO', NULL, NULL),
  ('FECHA_TERMINO',         'CONDICIONAL', 'APS_ART14', 'Plazo fijo: período igual o inferior a un año calendario; reemplazo: no excede la vigencia del contrato del reemplazado'),
  ('ESTABLECIMIENTO_SALUD', 'OBLIGATORIO', 'APS_ART2',  'Establecimiento municipal de atención primaria'),
  ('CATEGORIA',             'OBLIGATORIO', NULL, 'Estamento del régimen (control de contratos simultáneos de GPR)'),
  ('CARGO_POSICION',        'OBLIGATORIO', NULL, 'Dato operativo de GPR (núcleo contractual)'),
  ('CENTRO_COSTO',          'OBLIGATORIO', NULL, 'Dato operativo de GPR (núcleo contractual)'),
  ('FECHA_EFECTIVA',        'OBLIGATORIO', NULL, 'Regla transversal de GPR'),
  ('MOTIVO',                'OPCIONAL',    NULL, NULL)
) AS u(code, req, src, note)
WHERE f."profileId" = p."id" AND p."code" = 'APS' AND f."fieldCode" = u.code;

INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sourceCode", "sequence")
SELECT p."id", n.g, n.gl, n.code, n.label, 'ESPECIFICO', 'CONDICIONAL', n.storage, n.opts, n.note, 'APS_ART14', n.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('CALIDAD', 'Modalidad contractual', 'PERSONA_REEMPLAZADA', 'Funcionario reemplazado', 'Contract.replacesContractId', NULL, 'Contrato de reemplazo', 240),
  ('CALIDAD', 'Modalidad contractual', 'CAUSA_AUSENCIA',      'Causa de la ausencia',    'Contract.coverageReason', 'Modality:causeOptions', 'Impedimento, enfermedad o ausencia autorizada', 241)
) AS n(g, gl, code, label, storage, opts, note, seq)
WHERE p."code" = 'APS';

INSERT INTO "ContractRegimeRequirement" ("profileId", "code", "label", "kind", "modalityCode", "sourceCode", "sequence")
SELECT p."id", r.code, r.label, r.kind, r.modality, r.src, r.seq
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('CONCURSO_PUBLICO',   'Concurso público de antecedentes',                                            'PROCEDIMIENTO', 'INDEFINIDO', 'APS_ART14', 10),
  ('CIUDADANIA',         'Ser ciudadano (o excepción de la Comisión de Concursos para profesionales extranjeros)', 'DOCUMENTO', NULL, 'APS_ART13', 20),
  ('RECLUTAMIENTO',      'Cumplir la ley de reclutamiento y movilización, cuando proceda',               'DECLARACION',  NULL, 'APS_ART13', 30),
  ('SALUD_COMPATIBLE',   'Salud compatible con el desempeño del cargo',                                  'DOCUMENTO',    NULL, 'APS_ART13', 40),
  ('REQUISITOS_CATEGORIA', 'Requisitos de la categoría (arts. 6 a 9): título o licencia exigidos',      'DOCUMENTO',    NULL, 'APS_ART13', 50),
  ('NO_INHABILITADO',    'No estar inhabilitado o suspendido para cargos públicos ni condenado por crimen o simple delito', 'VERIFICACION', NULL, 'APS_ART13', 60),
  ('SIN_CESE_DEFICIENTE', 'No haber cesado en un cargo público por calificación deficiente o medida disciplinaria en los últimos 5 años', 'DECLARACION', NULL, 'APS_ART13', 70)
) AS r(code, label, kind, modality, src, seq)
WHERE p."code" = 'APS';

-- El perfil APS se versiona (nueva versión por cambio): la unicidad es por contrato y versión.
DROP INDEX IF EXISTS "ApsContractProfile_contractId_key";
CREATE UNIQUE INDEX "ApsContractProfile_contractId_version_key" ON "ApsContractProfile" ("contractId", "version");

-- MREG-05: categoría funcionaria y nivel por contrato y Fecha Efectiva en la Clase de Datos CTR.
INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "referenceEntity", "required", "minValue", "maxValue", "maxLength", "allowedValues", "effectiveFrom", "updatedAt") VALUES
  ('pdi_ctr_categoria_funcionaria', 'CTR.CATEGORIA_FUNCIONARIA', 'pdc_ctr', 'Categoría funcionaria APS (Ley 19.378, art. 5)', 'Desde el perfil APS del contrato, con su Fecha Efectiva', 'REFERENCE', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', 'ApsEmployeeCategory', false, NULL, NULL, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP),
  ('pdi_ctr_nivel', 'CTR.NIVEL', 'pdc_ctr', 'Nivel de carrera funcionaria APS (Ley 19.378, art. 37)', 'Desde el perfil APS del contrato, con su Fecha Efectiva', 'INTEGER', 'CONTRACT', 'COMMON', 'ATRIBUTO_CONTRACTUAL', NULL, false, 1, 15, NULL, '{}', '1900-01-01', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
