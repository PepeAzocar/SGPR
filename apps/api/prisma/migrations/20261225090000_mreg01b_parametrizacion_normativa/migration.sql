-- MREG-01 (consolidación) — Parametrización normativa compartida de la contratación multirrégimen.
-- Aditiva: agrega trazabilidad normativa (fuente, versión del texto, vigencia, estado de validación),
-- modalidades por régimen, parámetros legales, requisitos de ingreso y borradores de contratación
-- (registro incompleto). No modifica contratos, nóminas ni catálogos existentes.

-- Fuentes normativas: cada regla, campo, modalidad o instrumento cita la suya.
CREATE TABLE "RegimeLegalSource" (
  "code"             VARCHAR(40) PRIMARY KEY,
  "norm"             VARCHAR(150) NOT NULL,
  "article"          VARCHAR(150) NOT NULL,
  "url"              VARCHAR(300),
  -- Fecha de la versión del texto oficial consultado (LeyChile).
  "textVersion"      DATE,
  "validFrom"        DATE,
  "validTo"          DATE,
  "validationStatus" VARCHAR(25) NOT NULL CHECK ("validationStatus" IN ('VERIFICADO_TEXTO', 'PENDIENTE_VALIDACION')),
  "summary"          VARCHAR(600) NOT NULL,
  "verifiedAt"       DATE,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "ContractRegimeProfile"
  ADD COLUMN "sourceCode" VARCHAR(40) REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT,
  -- Naturalezas jurídicas de empleador a las que se aplica el régimen (NULL: cualquiera).
  ADD COLUMN "employerNatures" TEXT[],
  ADD COLUMN "validFrom" DATE,
  ADD COLUMN "validTo" DATE;

ALTER TABLE "ContractRegimeField" ADD COLUMN "sourceCode" VARCHAR(40) REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT;

ALTER TABLE "ContractRegimeInstrument"
  ADD COLUMN "sourceCode" VARCHAR(40) REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT,
  ADD COLUMN "employerNatures" TEXT[],
  -- Tipo documental de Gestión Documental con que se emitiría (CONTRATO, ANEXO, RESOLUCION, ...).
  ADD COLUMN "documentType" VARCHAR(30),
  -- FIRMA_ELECTRONICA: el circuito de firma existente; SEGUN_NORMATIVA: acto administrativo propio
  -- (p. ej., decreto alcaldicio); POR_DEFINIR: sin definición.
  ADD COLUMN "signatureMode" VARCHAR(20) NOT NULL DEFAULT 'POR_DEFINIR' CHECK ("signatureMode" IN ('FIRMA_ELECTRONICA', 'SEGUN_NORMATIVA', 'POR_DEFINIR'));

-- Modalidad (calidad) de vinculación permitida por régimen y naturaleza del empleador.
CREATE TABLE "ContractRegimeModality" (
  "id"                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "profileId"           TEXT NOT NULL REFERENCES "ContractRegimeProfile"("id") ON DELETE RESTRICT,
  "contractTypeId"      TEXT NOT NULL REFERENCES "ContractType"("id") ON DELETE RESTRICT,
  "employerNatures"     TEXT[],
  "requiresEndDate"     BOOLEAN NOT NULL DEFAULT FALSE,
  -- Reemplazo: exige la persona reemplazada y la causa de su ausencia.
  "requiresReplacement" BOOLEAN NOT NULL DEFAULT FALSE,
  -- Causal de la modalidad (p. ej., contrata docente), con sus opciones legales.
  "causeOptions"        TEXT[],
  "durationNote"        VARCHAR(300),
  -- Tope de participación en la dotación (advertencia: exige datos de dotación y admite excepciones legales).
  "staffingShareMaxPct" NUMERIC(5, 2),
  "sourceCode"          VARCHAR(40) REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT,
  "validationStatus"    VARCHAR(25) NOT NULL CHECK ("validationStatus" IN ('VERIFICADO_TEXTO', 'PENDIENTE_VALIDACION')),
  "isActive"            BOOLEAN NOT NULL DEFAULT TRUE,
  "sequence"            INTEGER NOT NULL DEFAULT 100,
  CONSTRAINT "ContractRegimeModality_profile_type_key" UNIQUE ("profileId", "contractTypeId")
);

-- Parámetros legales del régimen con fuente, vigencia y estado (no se escriben en el código).
CREATE TABLE "ContractRegimeRule" (
  "id"               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "profileId"        TEXT NOT NULL REFERENCES "ContractRegimeProfile"("id") ON DELETE RESTRICT,
  "code"             VARCHAR(40) NOT NULL,
  -- MAX_WEEKLY_HOURS | MIN_PART_TIME_HOURS | MAX_TEACHING_HOURS_PER_44 | LEVEL_RANGE
  "kind"             VARCHAR(30) NOT NULL CHECK ("kind" IN ('MAX_WEEKLY_HOURS', 'MIN_PART_TIME_HOURS', 'MAX_TEACHING_HOURS_PER_44', 'LEVEL_RANGE')),
  "valueMin"         NUMERIC(8, 2),
  "valueMax"         NUMERIC(8, 2),
  -- Categorías a las que se limita (p. ej., D, E, F); NULL: todas.
  "categories"       TEXT[],
  "employerNatures"  TEXT[],
  "description"      VARCHAR(300) NOT NULL,
  "sourceCode"       VARCHAR(40) NOT NULL REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT,
  "validFrom"        DATE,
  "validTo"          DATE,
  "validationStatus" VARCHAR(25) NOT NULL CHECK ("validationStatus" IN ('VERIFICADO_TEXTO', 'PENDIENTE_VALIDACION')),
  CONSTRAINT "ContractRegimeRule_profile_code_key" UNIQUE ("profileId", "code")
);

-- Requisitos de ingreso y documentación exigibles antes de formalizar.
CREATE TABLE "ContractRegimeRequirement" (
  "id"              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "profileId"       TEXT NOT NULL REFERENCES "ContractRegimeProfile"("id") ON DELETE RESTRICT,
  "code"            VARCHAR(40) NOT NULL,
  "label"           VARCHAR(250) NOT NULL,
  "kind"            VARCHAR(15) NOT NULL CHECK ("kind" IN ('DOCUMENTO', 'DECLARACION', 'VERIFICACION', 'PROCEDIMIENTO')),
  -- Código de la modalidad (tipo de contrato) a la que se limita; NULL: todas.
  "modalityCode"    VARCHAR(30),
  "employerNatures" TEXT[],
  "sourceCode"      VARCHAR(40) NOT NULL REFERENCES "RegimeLegalSource"("code") ON DELETE RESTRICT,
  "sequence"        INTEGER NOT NULL DEFAULT 100,
  CONSTRAINT "ContractRegimeRequirement_profile_code_key" UNIQUE ("profileId", "code")
);

-- Registro incompleto de una contratación (cualquier régimen). No es un contrato: no integra ni
-- se calcula; un régimen preparado nunca se formaliza desde aquí.
CREATE TABLE "ContractHiringDraft" (
  "id"              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "laborRegimeId"   TEXT NOT NULL REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "employeeId"      TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "contractTypeId"  TEXT REFERENCES "ContractType"("id") ON DELETE RESTRICT,
  "data"            JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status"          VARCHAR(12) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR', 'DESCARTADO')),
  -- Último resultado de la revisión (errores, advertencias, requisitos pendientes).
  "review"          JSONB,
  "createdBy"       VARCHAR(150),
  "updatedBy"       VARCHAR(150),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ContractHiringDraft_employee_idx" ON "ContractHiringDraft" ("employeeId");
CREATE INDEX "ContractHiringDraft_legalEntity_status_idx" ON "ContractHiringDraft" ("legalEntityId", "status");

-- Fuentes verificadas en el texto oficial vigente (LeyChile) el 2026-11-18.
INSERT INTO "RegimeLegalSource" ("code", "norm", "article", "url", "textVersion", "validFrom", "validationStatus", "summary", "verifiedAt") VALUES
 ('CT_ART22', 'DFL N° 1 de 2002 (Código del Trabajo)', 'art. 22', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2026-07-23', NULL, 'VERIFICADO_TEXTO',
  'Jornada ordinaria máxima de 40 horas semanales; excluidos de la limitación los trabajadores del inciso segundo (gerentes, administradores, sin fiscalización superior inmediata).', '2026-11-18'),
 ('L21561_TRANS1', 'Ley N° 21.561 (reducción de jornada)', 'art. primero transitorio', 'https://www.bcn.cl/leychile/navegar?idLey=21561', '2023-04-26', '2023-04-26', 'VERIFICADO_TEXTO',
  'Reducción gradual desde la publicación (26-04-2023): 44 horas al primer año, 42 al tercero y 40 al quinto.', '2026-11-18');

UPDATE "ContractRegimeProfile" SET "sourceCode" = 'CT_ART22' WHERE "code" = 'CT';

INSERT INTO "ContractRegimeRule" ("profileId", "code", "kind", "valueMax", "description", "sourceCode", "validFrom", "validTo", "validationStatus")
SELECT p."id", r.code, 'MAX_WEEKLY_HOURS', r.maxh, r.descr, 'L21561_TRANS1', r.vf::date, r.vt::date, 'VERIFICADO_TEXTO'
FROM "ContractRegimeProfile" p
CROSS JOIN (VALUES
  ('JORNADA_MAX_44', 44, 'Jornada ordinaria máxima (primer año de la Ley 21.561)', '2024-04-26', '2026-04-25'),
  ('JORNADA_MAX_42', 42, 'Jornada ordinaria máxima (tercer año de la Ley 21.561)', '2026-04-26', '2028-04-25'),
  ('JORNADA_MAX_40', 40, 'Jornada ordinaria máxima (art. 22, régimen permanente)', '2028-04-26', NULL)
) AS r(code, maxh, descr, vf, vt)
WHERE p."code" = 'CT';

INSERT INTO "RegimeLegalSource" ("code", "norm", "article", "url", "textVersion", "validationStatus", "summary", "verifiedAt") VALUES
 ('CT_ART159', 'DFL N° 1 de 2002 (Código del Trabajo)', 'art. 159 N° 4 y 5', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2026-07-23', 'VERIFICADO_TEXTO',
  'Plazo fijo: no más de un año (dos para gerentes o titulados de educación superior); la continuación o la segunda renovación lo convierte en indefinido. Término por conclusión del trabajo o servicio (obra o faena).', '2026-11-18');

-- Modalidades del Código del Trabajo: las ya operativas (sin Honorarios, que tiene su módulo).
-- Solo alimentan la clasificación del asistente; no cambian la validación del formulario vigente.
INSERT INTO "ContractRegimeModality" ("profileId", "contractTypeId", "requiresEndDate", "durationNote", "sourceCode", "validationStatus", "sequence")
SELECT p."id", t."id", m.reqend, m.note, 'CT_ART159', 'VERIFICADO_TEXTO', m.seq
FROM "ContractRegimeProfile" p
JOIN "ContractType" t ON t."laborRegimeId" = p."laborRegimeId" AND t."isActive"
JOIN (VALUES
  ('INDEFINIDO', FALSE, 'Contrato de duración indefinida.', 10),
  ('PLAZO_FIJO', TRUE,  'Hasta un año (dos años para gerentes o titulados de educación superior).', 20),
  ('POR_OBRA_O_FAENA', FALSE, 'Termina con la conclusión del trabajo o servicio que le dio origen.', 30)
) AS m(code, reqend, note, seq) ON m.code = t."code"
WHERE p."code" = 'CT';

UPDATE "ContractRegimeField" f SET "sourceCode" = 'CT_ART22'
FROM "ContractRegimeProfile" p WHERE f."profileId" = p."id" AND p."code" = 'CT' AND f."fieldCode" IN ('JORNADA', 'EXCLUSION_JORNADA');
UPDATE "ContractRegimeField" f SET "sourceCode" = 'CT_ART159'
FROM "ContractRegimeProfile" p WHERE f."profileId" = p."id" AND p."code" = 'CT' AND f."fieldCode" IN ('MODALIDAD', 'FECHA_TERMINO');
UPDATE "ContractRegimeInstrument" i SET "documentType" = CASE i."code" WHEN 'CONTRATO' THEN 'CONTRATO' ELSE 'ANEXO' END
FROM "ContractRegimeProfile" p WHERE i."profileId" = p."id" AND p."code" = 'CT';
