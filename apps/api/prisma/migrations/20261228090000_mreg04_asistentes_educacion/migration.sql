-- MREG-04 — Asistentes de la Educación: Ley 19.464 (municipal, corporaciones, particular subvencionado
-- y DL 3.166; Código del Trabajo) y Ley 21.109 (Servicios Locales de Educación Pública).
-- La normativa se determina por la naturaleza jurídica del empleador (art. 2 Ley 19.464; arts. 1 y 3
-- Ley 21.109; art. 47 Ley 21.040), no por pertenecer al área de Educación. Ambos quedan PREPARADOS.

INSERT INTO "RegimeLegalSource" ("code", "norm", "article", "url", "textVersion", "validationStatus", "summary", "verifiedAt") VALUES
 ('L19464_ART2', 'Ley N° 19.464', 'art. 2', 'https://www.bcn.cl/leychile/navegar?idNorma=30831', '2022-12-28', 'VERIFICADO_TEXTO', 'Se aplica a los asistentes de establecimientos municipales, de corporaciones municipales, particulares subvencionados y del DL 3.166, con funciones profesionales (no afectos a la Ley 19.070), de paradocencia o de servicios auxiliares.', '2026-11-18'),
 ('L19464_ART3', 'Ley N° 19.464', 'art. 3', 'https://www.bcn.cl/leychile/navegar?idNorma=30831', '2022-12-28', 'VERIFICADO_TEXTO', 'Inhabilidades por delitos; idoneidad sicológica acreditada con informe del Servicio de Salud; no estar inhabilitado para trabajar con menores (Ley 20.594).', '2026-11-18'),
 ('L19464_ART4', 'Ley N° 19.464', 'art. 4', 'https://www.bcn.cl/leychile/navegar?idNorma=30831', '2022-12-28', 'VERIFICADO_TEXTO', 'Los asistentes de establecimientos municipales o de corporaciones municipales se rigen por el Código del Trabajo (con permisos y licencias de la Ley 18.883 y reajustes del sector público).', '2026-11-18'),
 ('L21109_ART1', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'arts. 1 y 2', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Regula a los asistentes de establecimientos dependientes de los Servicios Locales de Educación Pública (y, en lo expresamente señalado, a los del DL 3.166); funciones profesionales, técnicas, administrativas o auxiliares.', '2026-11-18'),
 ('L21109_ART3', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 3', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Se rigen por esta ley y son considerados funcionarios públicos; el Código del Trabajo se aplica supletoriamente.', '2026-11-18'),
 ('L21109_ART4', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 4', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Inhabilidades por delitos e idoneidad sicológica para desempeñar la función.', '2026-11-18'),
 ('L21109_ART5', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 5', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Categorías según la función y competencias: profesional, técnica, administrativa y auxiliar.', '2026-11-18'),
 ('L21109_ART22', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 22', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Plazo fijo (no más de un año escolar; prórroga a enero y febrero en el caso indicado; la continuación o segunda renovación lo convierte en indefinido) o indefinido. Reemplazo: nombre y causa de la ausencia del reemplazado, funciones y perfil, como máximo por el período de ausencia.', '2026-11-18'),
 ('L21109_ART23', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 23', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'El contrato contiene: funciones según el perfil de competencias, establecimientos, jornada semanal con horario de inicio y término, duración y remuneración.', '2026-11-18'),
 ('L21109_ART39', 'Ley N° 21.109 (Estatuto de los Asistentes de la Educación Pública)', 'art. 39', 'https://www.bcn.cl/leychile/navegar?idNorma=1123513', '2026-07-01', 'VERIFICADO_TEXTO', 'Jornada semanal ordinaria no superior a 44 horas cronológicas para un mismo empleador, con 30 minutos de colación desde 43 horas.', '2026-11-18');

UPDATE "ContractRegimeProfile"
SET "name" = 'Asistentes de la Educación — Ley 19.464',
    "description" = 'Asistentes de establecimientos municipales, de corporaciones municipales, particulares subvencionados o del DL 3.166 (Ley 19.464; relación regida por el Código del Trabajo). Funciones profesional, de paradocencia o de servicios auxiliares. No pertenecen por ello al Estatuto Docente.',
    "sourceCode" = 'L19464_ART2',
    "employerNatures" = ARRAY['MUNICIPALIDAD', 'CORPORACION_MUNICIPAL', 'PARTICULAR_SUBVENCIONADO', 'ADMINISTRACION_DELEGADA'],
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'AE';

INSERT INTO "ContractRegimeProfile" ("laborRegimeId", "code", "name", "description", "hiringStatus", "blockedMessage", "sequence", "sourceCode", "employerNatures")
SELECT r."id", 'AEP', 'Asistentes de la Educación Pública — Ley 21.109',
  'Asistentes de establecimientos de los Servicios Locales de Educación Pública (Ley 21.109): funcionarios públicos, con el Código del Trabajo como norma supletoria. Categorías profesional, técnica, administrativa y auxiliar.',
  'PREPARADO', 'Régimen preparado para configuración contractual. La formalización estará disponible una vez incorporadas y validadas sus reglas específicas.', 45, 'L21109_ART1', ARRAY['SLEP']
FROM "LaborRegime" r WHERE r."code" = 'LEY_21109'
  AND NOT EXISTS (SELECT 1 FROM "ContractRegimeProfile" p WHERE p."laborRegimeId" = r."id");

-- Estamentos (categorías funcionales) por ley.
INSERT INTO "StaffCategory" ("id", "code", "name", "description", "laborRegimeId", "isActive", "createdBy", "updatedAt")
SELECT gen_random_uuid()::text, s.code, s.name, s.descr, r."id", TRUE, 'MREG-04', CURRENT_TIMESTAMP
FROM "LaborRegime" r
JOIN (VALUES
  ('LEY_19464', 'PROFESIONAL',          'Función profesional',          'Profesionales no afectos a la Ley 19.070 (título de al menos 8 semestres) — Ley 19.464, art. 2 a)'),
  ('LEY_19464', 'PARADOCENCIA',         'Función de paradocencia',      'Nivel técnico, complementaria a la labor educativa — Ley 19.464, art. 2 b)'),
  ('LEY_19464', 'SERVICIOS_AUXILIARES', 'Servicios auxiliares',         'Cuidado, protección, mantención y limpieza — Ley 19.464, art. 2 c)'),
  ('LEY_21109', 'PROFESIONAL',          'Categoría profesional',        'Ley 21.109, art. 5'),
  ('LEY_21109', 'TECNICA',              'Categoría técnica',            'Ley 21.109, art. 5'),
  ('LEY_21109', 'ADMINISTRATIVA',       'Categoría administrativa',     'Ley 21.109, art. 5'),
  ('LEY_21109', 'AUXILIAR',             'Categoría auxiliar',           'Ley 21.109, art. 5')
) AS s(regime, code, name, descr) ON s.regime = r."code"
WHERE NOT EXISTS (SELECT 1 FROM "StaffCategory" x WHERE x."laborRegimeId" = r."id" AND x."code" = s.code);

INSERT INTO "ContractType" ("id", "code", "name", "laborRegimeId", "requiresEndDate", "allowsExtension", "allowsIndefiniteConversion", "payrollRelevant", "isActive", "updatedAt")
SELECT gen_random_uuid()::text, t.code, t.name, r."id", t.reqend, FALSE, FALSE, TRUE, TRUE, CURRENT_TIMESTAMP
FROM "LaborRegime" r
JOIN (VALUES
  ('LEY_21109', 'INDEFINIDO', 'Contrato indefinido', FALSE),
  ('LEY_21109', 'PLAZO_FIJO', 'Contrato a plazo fijo (hasta un año escolar)', TRUE),
  ('LEY_21109', 'REEMPLAZO',  'Contrato de reemplazo', FALSE),
  ('LEY_19464', 'INDEFINIDO', 'Contrato indefinido (Código del Trabajo)', FALSE),
  ('LEY_19464', 'PLAZO_FIJO', 'Contrato a plazo fijo (Código del Trabajo)', TRUE)
) AS t(regime, code, name, reqend) ON t.regime = r."code"
WHERE NOT EXISTS (SELECT 1 FROM "ContractType" x WHERE x."laborRegimeId" = r."id" AND x."code" = t.code);

INSERT INTO "ContractRegimeModality" ("profileId", "contractTypeId", "employerNatures", "requiresEndDate", "requiresReplacement", "durationNote", "sourceCode", "validationStatus", "sequence")
SELECT p."id", t."id", m.natures, m.reqend, m.reqrep, m.note, m.src, m.status, m.seq
FROM "ContractRegimeProfile" p
JOIN "ContractType" t ON t."laborRegimeId" = p."laborRegimeId"
JOIN (VALUES
  ('AEP', 'INDEFINIDO', ARRAY['SLEP'], FALSE, FALSE, 'Contrato indefinido (art. 22).', 'L21109_ART22', 'VERIFICADO_TEXTO', 10),
  ('AEP', 'PLAZO_FIJO', ARRAY['SLEP'], TRUE,  FALSE, 'No más de un año escolar; prórroga a enero y febrero con contrato vigente al 1 de diciembre y más de seis meses (y no más de dos años) de desempeño; la continuación o la segunda renovación lo convierte en indefinido (art. 22).', 'L21109_ART22', 'VERIFICADO_TEXTO', 20),
  ('AEP', 'REEMPLAZO',  ARRAY['SLEP'], FALSE, TRUE,  'Suple a otro asistente con contrato vigente; indica nombre y causa de la ausencia, funciones y perfil; como máximo por el período de ausencia (art. 22).', 'L21109_ART22', 'VERIFICADO_TEXTO', 30),
  ('AE',  'INDEFINIDO', ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], FALSE, FALSE, 'Código del Trabajo (art. 4 para municipal y corporaciones). Particular subvencionado y DL 3.166: por validar.', 'L19464_ART4', 'PENDIENTE_VALIDACION', 10),
  ('AE',  'PLAZO_FIJO', ARRAY['MUNICIPALIDAD','CORPORACION_MUNICIPAL','PARTICULAR_SUBVENCIONADO','ADMINISTRACION_DELEGADA'], TRUE,  FALSE, 'Código del Trabajo (art. 4 para municipal y corporaciones). Particular subvencionado y DL 3.166: por validar.', 'L19464_ART4', 'PENDIENTE_VALIDACION', 20)
) AS m(profile, code, natures, reqend, reqrep, note, src, status, seq) ON m.code = t."code" AND m.profile = p."code";

-- Jornada: Ley 21.109 fija 44 horas. La Ley 19.464 remite al Código del Trabajo (gradualidad de la
-- Ley 21.561): se registra como pendiente de validación jurídica para este personal.
INSERT INTO "ContractRegimeRule" ("profileId", "code", "kind", "valueMax", "description", "sourceCode", "validFrom", "validTo", "validationStatus")
SELECT p."id", r.code, 'MAX_WEEKLY_HOURS', r.maxh, r.descr, r.src, r.vf::date, r.vt::date, r.status
FROM "ContractRegimeProfile" p
JOIN (VALUES
  ('AEP', 'JORNADA_MAX_44', 44::numeric, 'Hasta 44 horas cronológicas semanales para un mismo empleador (art. 39).', 'L21109_ART39', NULL::text, NULL::text, 'VERIFICADO_TEXTO'),
  ('AE',  'JORNADA_MAX_44', 44, 'Código del Trabajo: 44 horas (primer año de la Ley 21.561).', 'L21561_TRANS1', '2024-04-26', '2026-04-25', 'PENDIENTE_VALIDACION'),
  ('AE',  'JORNADA_MAX_42', 42, 'Código del Trabajo: 42 horas (tercer año de la Ley 21.561).', 'L21561_TRANS1', '2026-04-26', '2028-04-25', 'PENDIENTE_VALIDACION'),
  ('AE',  'JORNADA_MAX_40', 40, 'Código del Trabajo: 40 horas (art. 22).', 'L21561_TRANS1', '2028-04-26', NULL, 'PENDIENTE_VALIDACION')
) AS r(profile, code, maxh, descr, src, vf, vt, status) ON r.profile = p."code";

-- Campos del perfil 21.109: núcleo común (copiado de la estructura de Asistentes) + contenido del art. 23.
INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sequence")
SELECT n."id", f."groupCode", f."groupLabel", f."fieldCode", f."label", f."origin", f."requirement", f."storage", f."optionsSource", f."note", f."sequence"
FROM "ContractRegimeField" f
JOIN "ContractRegimeProfile" a ON a."id" = f."profileId" AND a."code" = 'AE'
CROSS JOIN "ContractRegimeProfile" n
WHERE n."code" = 'AEP' AND f."origin" = 'COMUN'
  AND NOT EXISTS (SELECT 1 FROM "ContractRegimeField" x WHERE x."profileId" = n."id" AND x."fieldCode" = f."fieldCode");

INSERT INTO "ContractRegimeField" ("profileId", "groupCode", "groupLabel", "fieldCode", "label", "origin", "requirement", "storage", "optionsSource", "note", "sourceCode", "sequence")
SELECT p."id", n.g, n.gl, n.code, n.label, 'ESPECIFICO', n.req, n.storage, n.opts, n.note, n.src, n.seq
FROM "ContractRegimeProfile" p
JOIN (VALUES
  ('AEP', 'FUNCION', 'Categoría y función', 'DESCRIPCION_FUNCIONES', 'Funciones según el perfil de competencias', 'OBLIGATORIO', 'ContractHiringDraft.data', NULL, 'Art. 23 N° 1', 'L21109_ART23', 200),
  ('AEP', 'ESTABLECIMIENTO', 'Establecimiento educacional', 'ESTABLECIMIENTOS', 'Establecimiento(s) donde se desempeña', 'OBLIGATORIO', 'ContractHiringDraft.data', NULL, 'Art. 23 N° 2', 'L21109_ART23', 210),
  ('AEP', 'JORNADA', 'Jornada', 'HORARIO_JORNADA', 'Horario de inicio y término de la jornada', 'OBLIGATORIO', 'ContractHiringDraft.data', NULL, 'Art. 23 N° 3', 'L21109_ART23', 220),
  ('AEP', 'CALIDAD', 'Calidad contractual', 'PERSONA_REEMPLAZADA', 'Asistente reemplazado', 'CONDICIONAL', 'Contract.replacesContractId', NULL, 'Contrato de reemplazo (art. 22)', 'L21109_ART22', 230),
  ('AEP', 'CALIDAD', 'Calidad contractual', 'CAUSA_AUSENCIA', 'Causa de la ausencia', 'CONDICIONAL', 'Contract.coverageReason', NULL, 'Contrato de reemplazo (art. 22)', 'L21109_ART22', 231),
  ('AEP', 'TRASPASO', 'Traspaso institucional', 'SITUACION_TRASPASO', 'Situación de traspaso desde el municipio', 'POR_DEFINIR', NULL, NULL, 'Disposiciones transitorias de las leyes 21.040 y 21.109: por analizar con el empleador', NULL, 240),
  ('AEP', 'REMUNERACION', 'Antecedentes remuneracionales', 'ANTECEDENTES_AEP', 'Antecedentes remuneracionales', 'POR_DEFINIR', NULL, NULL, 'Remuneración: contenido obligatorio del contrato (art. 23 N° 5); su estructura queda por definir', NULL, 250)
) AS n(profile, g, gl, code, label, req, storage, opts, note, src, seq) ON n.profile = p."code";

UPDATE "ContractRegimeField" f SET "requirement" = u.req, "sourceCode" = u.src, "note" = u.note,
  "optionsSource" = COALESCE(u.opts, f."optionsSource")
FROM "ContractRegimeProfile" p, (VALUES
  ('AE',  'CATEGORIA',            'OBLIGATORIO', 'L19464_ART2', 'Profesional, paradocencia o servicios auxiliares', NULL::text),
  ('AE',  'CATEGORIA_FUNCIONAL',  'OBLIGATORIO', 'L19464_ART2', 'Corresponde al estamento del contrato', 'StaffCategory'),
  ('AE',  'NORMATIVA_APLICABLE',  'OBLIGATORIO', 'L19464_ART2', 'Se determina por la naturaleza jurídica del empleador; SLEP: Ley 21.109', NULL),
  ('AE',  'MODALIDAD',            'OBLIGATORIO', 'L19464_ART4', 'Código del Trabajo', NULL),
  ('AE',  'JORNADA',              'OBLIGATORIO', 'L19464_ART4', 'Código del Trabajo (pendiente de validación para particular subvencionado)', NULL),
  ('AEP', 'CATEGORIA',            'OBLIGATORIO', 'L21109_ART5', 'Profesional, técnica, administrativa o auxiliar', NULL),
  ('AEP', 'MODALIDAD',            'OBLIGATORIO', 'L21109_ART22', 'Plazo fijo, indefinido o reemplazo', NULL),
  ('AEP', 'JORNADA',              'OBLIGATORIO', 'L21109_ART39', 'Hasta 44 horas semanales', NULL),
  ('AEP', 'FECHA_TERMINO',        'CONDICIONAL', 'L21109_ART22', 'Plazo fijo: no más de un año escolar', NULL),
  ('AEP', 'REMUNERACION_BASE',    'OBLIGATORIO', 'L21109_ART23', 'Contenido obligatorio del contrato', NULL)
) AS u(profile, code, req, src, note, opts)
WHERE f."profileId" = p."id" AND p."code" = u.profile AND f."fieldCode" = u.code;

UPDATE "ContractRegimeField" f SET "requirement" = u.req, "note" = u.note
FROM "ContractRegimeProfile" p, (VALUES
  ('CARGO_POSICION', 'OBLIGATORIO', 'Dato operativo de GPR (núcleo contractual)'),
  ('CENTRO_COSTO',   'OBLIGATORIO', 'Dato operativo de GPR (núcleo contractual)'),
  ('FECHA_INICIO',   'OBLIGATORIO', NULL),
  ('FECHA_EFECTIVA', 'OBLIGATORIO', 'Regla transversal de GPR'),
  ('MOTIVO',         'OPCIONAL',    NULL)
) AS u(code, req, note)
WHERE f."profileId" = p."id" AND p."code" IN ('AE', 'AEP') AND f."fieldCode" = u.code;

INSERT INTO "ContractRegimeInstrument" ("profileId", "code", "name", "status", "sequence", "sourceCode", "documentType")
SELECT p."id", i.code, i.name, 'POR_DEFINIR', i.seq, i.src, i.dt
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES ('CONTRATO', 'Contrato de trabajo (art. 23)', 10, 'L21109_ART23', 'CONTRATO'), ('ANEXO', 'Modificación del contrato (art. 24)', 20, 'L21109_ART23', 'ANEXO')) AS i(code, name, seq, src, dt)
WHERE p."code" = 'AEP';

UPDATE "ContractRegimeInstrument" i SET "sourceCode" = 'L19464_ART4', "documentType" = 'CONTRATO', "name" = 'Contrato de trabajo (Código del Trabajo)'
FROM "ContractRegimeProfile" p WHERE i."profileId" = p."id" AND p."code" = 'AE' AND i."code" = 'CONTRATO';

INSERT INTO "ContractRegimeRequirement" ("profileId", "code", "label", "kind", "sourceCode", "sequence")
SELECT p."id", r.code, r.label, r.kind, r.src, r.seq
FROM "ContractRegimeProfile" p
JOIN (VALUES
  ('AE',  'INHABILIDADES',        'Sin condenas por los delitos que inhabilitan para ser asistente de la educación', 'VERIFICACION', 'L19464_ART3', 10),
  ('AE',  'IDONEIDAD_PSICOLOGICA', 'Idoneidad sicológica acreditada con informe del Servicio de Salud',               'DOCUMENTO',    'L19464_ART3', 20),
  ('AE',  'INHABILIDAD_MENORES',  'No inhabilitado para trabajar con menores de edad (Ley 20.594)',                  'VERIFICACION', 'L19464_ART3', 30),
  ('AEP', 'INHABILIDADES',        'Sin condenas por los delitos que inhabilitan para ser asistente de la educación', 'VERIFICACION', 'L21109_ART4', 10),
  ('AEP', 'IDONEIDAD_PSICOLOGICA', 'Idoneidad sicológica para desempeñar la función',                                'DOCUMENTO',    'L21109_ART4', 20)
) AS r(profile, code, label, kind, src, seq) ON r.profile = p."code";

-- Instrumentos base del perfil 21.109 (ya creado arriba) — resolución y nombramiento no aplican: es contrato (art. 23).
