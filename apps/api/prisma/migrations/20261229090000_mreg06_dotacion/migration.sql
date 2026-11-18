-- MREG-06 — Dotación por empleador y régimen, con vigencia, para los topes de contratación de los estatutos.
-- Aditiva. Docente (art. 26): el 20% de horas de contratados admite excepciones → advierte y pide acreditar.
-- APS (art. 14): el 20% de horas a plazo fijo (sin contar reemplazos) no tiene excepción en el texto → bloquea.

CREATE TABLE "RegimeStaffingBudget" (
  "id"                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "legalEntityId"       TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "laborRegimeId"       TEXT NOT NULL REFERENCES "LaborRegime"("id") ON DELETE RESTRICT,
  "validFrom"           DATE NOT NULL,
  "validTo"             DATE,
  -- Total de horas cronológicas semanales de la dotación fijada.
  "totalWeeklyHours"    NUMERIC(10, 2) NOT NULL CHECK ("totalWeeklyHours" > 0),
  -- Acto que fija la dotación (decreto, resolución, plan anual).
  "instrumentReference" VARCHAR(200) NOT NULL,
  "notes"               VARCHAR(500),
  "createdBy"           VARCHAR(150),
  "updatedBy"           VARCHAR(150),
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "RegimeStaffingBudget_scope_from_key" UNIQUE ("legalEntityId", "laborRegimeId", "validFrom")
);

-- true: el tope bloquea (sin excepción legal en el texto); false: advierte (la ley admite excepciones).
ALTER TABLE "ContractRegimeModality" ADD COLUMN "staffingShareBlocking" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "ContractRegimeModality" m SET "staffingShareBlocking" = TRUE
FROM "ContractRegimeProfile" p, "ContractType" t
WHERE m."profileId" = p."id" AND m."contractTypeId" = t."id" AND p."code" = 'APS' AND t."code" = 'PLAZO_FIJO';

-- Excepción del art. 26 del Estatuto Docente como requisito a acreditar cuando se excede el 20%.
UPDATE "ContractRegimeRequirement" q SET "label" = 'Horas de contratados dentro del 20% de la dotación, o excepción del art. 26 acreditada (falta de postulantes o de cumplimiento de requisitos en los concursos)'
FROM "ContractRegimeProfile" p WHERE q."profileId" = p."id" AND p."code" = 'ED' AND q."code" = 'TOPE_CONTRATADOS';
