-- APS-01 (22-11-2026) — Ley 19.378: contención F1, ficha APS, carrera funcionaria, matrices y determinación del sueldo base.
-- Migración ADITIVA. No crea contratos, montos, escalas ni puntajes reales; no asigna roles a usuarios; no habilita pagos APS.
-- Especificación: docs/carrera_aps/APS-IND_especificacion_integral_2026-11-20.md (v2.0). Informe: docs/carrera_aps/IMPLEMENTACION_APS_2026-11-22.md.
-- Las escrituras de resultados (puntajes, celdas de matrices, montos determinados, sueldo base APS del contrato) solo se
-- admiten dentro de una transacción del motor APS (set_config('gpr.aps_engine','on', true)); cualquier otra vía falla.

-- ── 0. Utilidad: ¿la transacción actual es del motor APS? ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION aps_engine_on() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('gpr.aps_engine', true), '') = 'on'
$$;

-- ── 1. F1-04: anulación lógica (sin borrado físico) ───────────────────────────────────────────────────
ALTER TABLE "EmployeeApsTraining"
  ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidedBy" VARCHAR(150), ADD COLUMN "voidReason" VARCHAR(500),
  ADD COLUMN "registeredBy" VARCHAR(150),
  -- F1-01: resultado del motor de puntajes (solo el motor lo escribe).
  ADD COLUMN "calcStatus" VARCHAR(20) NOT NULL DEFAULT 'SIN_CALCULO',
  ADD COLUMN "calcReasons" JSONB, ADD COLUMN "calcAlgorithm" VARCHAR(40), ADD COLUMN "calcInputs" JSONB,
  ADD COLUMN "calcHash" VARCHAR(64), ADD COLUMN "calculatedAt" TIMESTAMP(3),
  -- Control técnico independiente y reconocimiento (personas distintas por RUN, validado en la aplicación).
  ADD COLUMN "technicalValidatedBy" VARCHAR(150), ADD COLUMN "technicalValidatedAt" TIMESTAMP(3),
  ADD COLUMN "recognizedBy" VARCHAR(150), ADD COLUMN "rejectionReason" VARCHAR(500);
ALTER TABLE "EmployeeApsTraining" ADD CONSTRAINT "EmployeeApsTraining_calcStatus_check"
  CHECK ("calcStatus" IN ('SIN_CALCULO', 'CALCULADO', 'PENDIENTE', 'NO_COMPUTABLE'));

ALTER TABLE "ApsEmployeeTrainingYear"
  ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidedBy" VARCHAR(150), ADD COLUMN "voidReason" VARCHAR(500),
  -- Libro anual (art. 54 DS 1.889; excedentes según la DT): ET, EP, ETC y versión del asiento.
  ADD COLUMN "carriedInPoints" DECIMAL(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN "pendingExcessPoints" DECIMAL(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN "careerCapExcessPoints" DECIMAL(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN "blockedPoints" DECIMAL(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN "ledgerVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ledgerAt" TIMESTAMP(3), ADD COLUMN "ledgerParameters" JSONB;

ALTER TABLE "ApsBiennium" ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidedBy" VARCHAR(150), ADD COLUMN "voidReason" VARCHAR(500);
ALTER TABLE "ApsRecognizedService" ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidedBy" VARCHAR(150), ADD COLUMN "voidReason" VARCHAR(500);
ALTER TABLE "ApsServiceExclusion" ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidedBy" VARCHAR(150), ADD COLUMN "voidReason" VARCHAR(500);

-- El detalle de capacitación ya no se borra en cascada con el control anual.
ALTER TABLE "EmployeeApsTraining" DROP CONSTRAINT IF EXISTS "EmployeeApsTraining_trainingYearId_fkey";
ALTER TABLE "EmployeeApsTraining" ADD CONSTRAINT "EmployeeApsTraining_trainingYearId_fkey"
  FOREIGN KEY ("trainingYearId") REFERENCES "ApsEmployeeTrainingYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION aps_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APS: los antecedentes de % no se eliminan físicamente; use la anulación lógica con motivo', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER aps_no_delete_training BEFORE DELETE ON "EmployeeApsTraining" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();
CREATE TRIGGER aps_no_delete_training_year BEFORE DELETE ON "ApsEmployeeTrainingYear" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();
CREATE TRIGGER aps_no_delete_biennium BEFORE DELETE ON "ApsBiennium" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();
CREATE TRIGGER aps_no_delete_recognized_service BEFORE DELETE ON "ApsRecognizedService" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();
CREATE TRIGGER aps_no_delete_service_exclusion BEFORE DELETE ON "ApsServiceExclusion" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();
CREATE TRIGGER aps_no_delete_career_history BEFORE DELETE ON "ApsCareerHistory" FOR EACH ROW EXECUTE FUNCTION aps_no_delete();

-- ── 2. F1-01: los puntajes de capacitación solo los escribe el motor ───────────────────────────────────
CREATE OR REPLACE FUNCTION aps_training_points_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF aps_engine_on() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."durationPoints" IS NOT NULL OR NEW."evaluationFactor" IS NOT NULL OR NEW."technicalFactor" IS NOT NULL
       OR NEW."calculatedPoints" IS NOT NULL OR NEW."recognizedPoints" IS NOT NULL OR NEW."recognitionDate" IS NOT NULL
       OR NEW."calcStatus" <> 'SIN_CALCULO' OR NEW."status" NOT IN ('REGISTERED', 'IN_PROGRESS') THEN
      RAISE EXCEPTION 'APS: los puntajes, factores, el reconocimiento y el estado de una capacitación los determina el motor APS (no se digitan)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."durationPoints" IS DISTINCT FROM OLD."durationPoints" OR NEW."evaluationFactor" IS DISTINCT FROM OLD."evaluationFactor"
     OR NEW."technicalFactor" IS DISTINCT FROM OLD."technicalFactor" OR NEW."calculatedPoints" IS DISTINCT FROM OLD."calculatedPoints"
     OR NEW."recognizedPoints" IS DISTINCT FROM OLD."recognizedPoints" OR NEW."recognitionDate" IS DISTINCT FROM OLD."recognitionDate"
     OR NEW."recognitionResolution" IS DISTINCT FROM OLD."recognitionResolution" OR NEW."calcStatus" IS DISTINCT FROM OLD."calcStatus"
     OR NEW."calcInputs" IS DISTINCT FROM OLD."calcInputs" OR NEW."calcHash" IS DISTINCT FROM OLD."calcHash"
     OR NEW."status" IS DISTINCT FROM OLD."status" OR NEW."technicalValidatedBy" IS DISTINCT FROM OLD."technicalValidatedBy"
     OR NEW."recognizedBy" IS DISTINCT FROM OLD."recognizedBy" THEN
    RAISE EXCEPTION 'APS: los puntajes, factores, el reconocimiento y el estado de una capacitación los determina el motor APS (no se digitan)' USING ERRCODE = 'P0001';
  END IF;
  -- Un antecedente reconocido no cambia sus datos de origen: se anula y se registra uno nuevo.
  IF OLD."status" = 'RECOGNIZED' AND (NEW."attendancePercentage" IS DISTINCT FROM OLD."attendancePercentage" OR NEW."finalGrade" IS DISTINCT FROM OLD."finalGrade"
     OR NEW."trainingActivityId" IS DISTINCT FROM OLD."trainingActivityId" OR NEW."careerYear" IS DISTINCT FROM OLD."careerYear" OR NEW."approved" IS DISTINCT FROM OLD."approved") THEN
    RAISE EXCEPTION 'APS: una capacitación reconocida no se modifica; anúlela con motivo y registre el antecedente correcto' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_training_points_guard BEFORE INSERT OR UPDATE ON "EmployeeApsTraining" FOR EACH ROW EXECUTE FUNCTION aps_training_points_guard();

CREATE OR REPLACE FUNCTION aps_training_year_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF aps_engine_on() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."earnedPoints" <> 0 OR NEW."recognizedPoints" <> 0 OR NEW."computablePoints" <> 0 OR NEW."careerAccumulatedPoints" <> 0
       OR NEW."carriedInPoints" <> 0 OR NEW."pendingExcessPoints" <> 0 OR NEW."careerCapExcessPoints" <> 0 OR NEW."blockedPoints" <> 0 OR NEW."closed" THEN
      RAISE EXCEPTION 'APS: el libro anual de capacitación lo asienta el motor APS (no se digita)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."earnedPoints" IS DISTINCT FROM OLD."earnedPoints" OR NEW."recognizedPoints" IS DISTINCT FROM OLD."recognizedPoints"
     OR NEW."computablePoints" IS DISTINCT FROM OLD."computablePoints" OR NEW."careerAccumulatedPoints" IS DISTINCT FROM OLD."careerAccumulatedPoints"
     OR NEW."annualLimit" IS DISTINCT FROM OLD."annualLimit" OR NEW."carriedInPoints" IS DISTINCT FROM OLD."carriedInPoints"
     OR NEW."pendingExcessPoints" IS DISTINCT FROM OLD."pendingExcessPoints" OR NEW."careerCapExcessPoints" IS DISTINCT FROM OLD."careerCapExcessPoints"
     OR NEW."blockedPoints" IS DISTINCT FROM OLD."blockedPoints" OR NEW."ledgerVersion" IS DISTINCT FROM OLD."ledgerVersion"
     OR NEW."closed" IS DISTINCT FROM OLD."closed" OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId" OR NEW."year" IS DISTINCT FROM OLD."year" THEN
    RAISE EXCEPTION 'APS: el libro anual de capacitación lo asienta el motor APS (no se digita)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_training_year_guard BEFORE INSERT OR UPDATE ON "ApsEmployeeTrainingYear" FOR EACH ROW EXECUTE FUNCTION aps_training_year_guard();

-- ── 3. F1-06: política de bienios versionada (historia automática, append-only) ───────────────────────
CREATE TABLE "BienniumPolicyVersion" (
  "id"              TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "policyId"        TEXT NOT NULL,
  "laborRegimeId"   TEXT,
  "version"         INTEGER NOT NULL,
  "maxBienniums"    INTEGER NOT NULL,
  "daysPerBiennium" INTEGER NOT NULL,
  "notes"           VARCHAR(300),
  "recordedBy"      VARCHAR(150),
  "recordedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BienniumPolicyVersion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BienniumPolicyVersion_policy_version_key" UNIQUE ("policyId", "version")
);
INSERT INTO "BienniumPolicyVersion" ("policyId", "laborRegimeId", "version", "maxBienniums", "daysPerBiennium", "notes", "recordedBy", "recordedAt")
SELECT id, "laborRegimeId", 1, "maxBienniums", "daysPerBiennium", notes, coalesce("updatedBy", 'migracion:APS-01 (estado inicial)'), "updatedAt" FROM "BienniumPolicy";

CREATE OR REPLACE FUNCTION biennium_policy_versioning() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Bienios: una política de bienios no se elimina (está versionada)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."maxBienniums" = OLD."maxBienniums" AND NEW."daysPerBiennium" = OLD."daysPerBiennium" AND NEW.notes IS NOT DISTINCT FROM OLD.notes THEN
    RETURN NEW;
  END IF;
  INSERT INTO "BienniumPolicyVersion" ("policyId", "laborRegimeId", "version", "maxBienniums", "daysPerBiennium", "notes", "recordedBy")
  VALUES (NEW.id, NEW."laborRegimeId", coalesce((SELECT max(version) FROM "BienniumPolicyVersion" WHERE "policyId" = NEW.id), 0) + 1,
          NEW."maxBienniums", NEW."daysPerBiennium", NEW.notes, NEW."updatedBy");
  RETURN NEW;
END $$;
CREATE TRIGGER biennium_policy_versioning AFTER INSERT OR UPDATE ON "BienniumPolicy" FOR EACH ROW EXECUTE FUNCTION biennium_policy_versioning();
CREATE TRIGGER biennium_policy_no_delete BEFORE DELETE ON "BienniumPolicy" FOR EACH ROW EXECUTE FUNCTION biennium_policy_versioning();

CREATE OR REPLACE FUNCTION aps_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APS: % es de solo agregado (append-only)', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER biennium_policy_version_append_only BEFORE UPDATE OR DELETE ON "BienniumPolicyVersion" FOR EACH ROW EXECUTE FUNCTION aps_append_only();

-- ── 4. F1-11: clase del evento de integración (ADMINISTRATIVO nunca produce efectos de pago) ───────────
ALTER TABLE "IntegrationEvent" ADD COLUMN "eventClass" VARCHAR(20), ADD COLUMN "correlationId" VARCHAR(100);
ALTER TABLE "IntegrationEvent" ADD CONSTRAINT "IntegrationEvent_eventClass_check" CHECK ("eventClass" IS NULL OR "eventClass" IN ('ADMINISTRATIVO', 'AUTORIZADO_PAGO'));

-- ── 5. Matriz 1 (puntajes → nivel) y Matriz 2 (escala de sueldos base), versionadas por entidad ────────
CREATE TABLE "ApsCareerMatrix" (
  "id"                   TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "legalEntityId"        TEXT NOT NULL,
  "version"              INTEGER NOT NULL,
  "validFrom"            DATE NOT NULL,
  "validTo"              DATE,
  "status"               VARCHAR(25) NOT NULL DEFAULT 'BORRADOR',
  "maxExperiencePoints"  DECIMAL(10,4) NOT NULL,
  "maxTrainingPoints"    DECIMAL(10,4) NOT NULL,
  "pointsPerBiennium"    DECIMAL(10,4) NOT NULL,
  "maxBienniums"         INTEGER NOT NULL DEFAULT 15,
  "resolutionType"       VARCHAR(60),
  "resolutionNumber"     VARCHAR(60),
  "resolutionDate"       DATE,
  "resolutionSha256"     VARCHAR(64),
  "approvingAuthority"   VARCHAR(200),
  "reason"               VARCHAR(500) NOT NULL,
  "supersedesId"         TEXT,
  "contentHash"          VARCHAR(64),
  "validationReport"     JSONB,
  "createdBy"            VARCHAR(150) NOT NULL,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedBy"          VARCHAR(150), "submittedAt" TIMESTAMP(3),
  "technicalValidatedBy" VARCHAR(150), "technicalValidatedAt" TIMESTAMP(3),
  "controlledBy"         VARCHAR(150), "controlledAt" TIMESTAMP(3),
  "rejectedBy"           VARCHAR(150), "rejectedAt" TIMESTAMP(3), "rejectionReason" VARCHAR(500),
  "updatedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApsCareerMatrix_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApsCareerMatrix_entity_version_key" UNIQUE ("legalEntityId", "version"),
  CONSTRAINT "ApsCareerMatrix_status_check" CHECK ("status" IN ('BORRADOR', 'PENDIENTE_VALIDACION', 'VALIDADA', 'APROBADA', 'ACTIVA', 'RECHAZADA', 'REEMPLAZADA')),
  CONSTRAINT "ApsCareerMatrix_validity_check" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "ApsCareerMatrix_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCareerMatrix_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ApsCareerMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "ApsSalaryScale" (
  "id"                   TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "legalEntityId"        TEXT NOT NULL,
  "version"              INTEGER NOT NULL,
  "validFrom"            DATE NOT NULL,
  "validTo"              DATE,
  "status"               VARCHAR(25) NOT NULL DEFAULT 'BORRADOR',
  -- §28.4: regla de jornada (PVJ-21) y redondeo declarados; nunca implícitos.
  "jornadaRule"          VARCHAR(20) NOT NULL DEFAULT 'PROPORCIONAL_44',
  "roundingRule"         VARCHAR(20) NOT NULL DEFAULT 'PESO_MITAD_ARRIBA',
  "councilAgreement"     VARCHAR(200),
  "resolutionType"       VARCHAR(60),
  "resolutionNumber"     VARCHAR(60),
  "resolutionDate"       DATE,
  "resolutionSha256"     VARCHAR(64),
  "approvingAuthority"   VARCHAR(200),
  "reason"               VARCHAR(500) NOT NULL,
  "supersedesId"         TEXT,
  "contentHash"          VARCHAR(64),
  "validationReport"     JSONB,
  "impactSimulation"     JSONB,
  "createdBy"            VARCHAR(150) NOT NULL,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedBy"          VARCHAR(150), "submittedAt" TIMESTAMP(3),
  "technicalValidatedBy" VARCHAR(150), "technicalValidatedAt" TIMESTAMP(3),
  "controlledBy"         VARCHAR(150), "controlledAt" TIMESTAMP(3),
  "rejectedBy"           VARCHAR(150), "rejectedAt" TIMESTAMP(3), "rejectionReason" VARCHAR(500),
  "updatedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApsSalaryScale_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApsSalaryScale_entity_version_key" UNIQUE ("legalEntityId", "version"),
  CONSTRAINT "ApsSalaryScale_status_check" CHECK ("status" IN ('BORRADOR', 'PENDIENTE_VALIDACION', 'VALIDADA', 'APROBADA', 'ACTIVA', 'RECHAZADA', 'REEMPLAZADA')),
  CONSTRAINT "ApsSalaryScale_jornada_check" CHECK ("jornadaRule" IN ('PROPORCIONAL_44', 'TABLA_POR_JORNADA')),
  CONSTRAINT "ApsSalaryScale_rounding_check" CHECK ("roundingRule" IN ('PESO_MITAD_ARRIBA', 'PESO_TRUNCADO')),
  CONSTRAINT "ApsSalaryScale_validity_check" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "ApsSalaryScale_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryScale_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ApsSalaryScale"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Celdas: se reutilizan ApsCareerLevel (Matriz 1) y ApsBaseSalaryScale (Matriz 2), hoy vacías.
ALTER TABLE "ApsCareerLevel" ADD COLUMN "matrixId" TEXT, ADD COLUMN "conditions" VARCHAR(500), ADD COLUMN "basis" VARCHAR(500);
ALTER TABLE "ApsCareerLevel" ADD CONSTRAINT "ApsCareerLevel_matrixId_fkey" FOREIGN KEY ("matrixId") REFERENCES "ApsCareerMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "ApsCareerLevel_matrix_cell_key" ON "ApsCareerLevel" ("matrixId", "categoryId", "levelNumber");
ALTER TABLE "ApsCareerLevel" ADD CONSTRAINT "ApsCareerLevel_level_check" CHECK ("levelNumber" BETWEEN 1 AND 15);
ALTER TABLE "ApsBaseSalaryScale" ADD COLUMN "scaleId" TEXT;
ALTER TABLE "ApsBaseSalaryScale" ADD CONSTRAINT "ApsBaseSalaryScale_scaleId_fkey" FOREIGN KEY ("scaleId") REFERENCES "ApsSalaryScale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "ApsBaseSalaryScale_scale_cell_key" ON "ApsBaseSalaryScale" ("scaleId", "categoryId", "careerLevel", "weeklyHours");
ALTER TABLE "ApsBaseSalaryScale" ADD CONSTRAINT "ApsBaseSalaryScale_level_check" CHECK ("careerLevel" BETWEEN 1 AND 15);
ALTER TABLE "ApsBaseSalaryScale" ADD CONSTRAINT "ApsBaseSalaryScale_amount_check" CHECK ("amount" > 0);

-- F1-08 / F1-09: una celda solo se escribe en una versión BORRADOR de su encabezado, de la MISMA entidad (V-12).
CREATE OR REPLACE FUNCTION aps_matrix_cell_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT; ent TEXT; hdr TEXT; cell_ent TEXT; rec JSONB; fk TEXT;
BEGIN
  -- Acceso por JSON: la misma función sirve a dos tablas con columnas distintas (matrixId / scaleId).
  fk := CASE WHEN TG_TABLE_NAME = 'ApsCareerLevel' THEN 'matrixId' ELSE 'scaleId' END;
  rec := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  hdr := rec->>fk;
  IF TG_TABLE_NAME = 'ApsCareerLevel' THEN
    SELECT status, "legalEntityId" INTO st, ent FROM "ApsCareerMatrix" WHERE id = hdr;
  ELSE
    SELECT status, "legalEntityId" INTO st, ent FROM "ApsSalaryScale" WHERE id = hdr;
  END IF;
  IF hdr IS NULL THEN
    RAISE EXCEPTION 'APS: una celda de matriz debe pertenecer a una versión de matriz (no se admiten filas sueltas)' USING ERRCODE = 'P0001';
  END IF;
  IF st IS DISTINCT FROM 'BORRADOR' THEN
    RAISE EXCEPTION 'APS: la matriz % no está en BORRADOR (%); cambiar una celda exige una nueva versión completa', hdr, st USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  cell_ent := rec->>'administrativeEntityId';
  IF cell_ent <> ent THEN
    RAISE EXCEPTION 'APS: la celda pertenece a otra entidad administradora que su matriz (V-12)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD)->>fk) IS DISTINCT FROM hdr THEN
    RAISE EXCEPTION 'APS: una celda no cambia de matriz' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_career_cell_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsCareerLevel" FOR EACH ROW EXECUTE FUNCTION aps_matrix_cell_guard();
CREATE TRIGGER aps_scale_cell_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsBaseSalaryScale" FOR EACH ROW EXECUTE FUNCTION aps_matrix_cell_guard();

-- Encabezados: transiciones permitidas, contenido fijo fuera de BORRADOR, sin borrado.
CREATE OR REPLACE FUNCTION aps_matrix_header_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep TEXT[] := ARRAY['status', 'updatedAt', 'validTo', 'submittedBy', 'submittedAt', 'technicalValidatedBy', 'technicalValidatedAt',
  'controlledBy', 'controlledAt', 'rejectedBy', 'rejectedAt', 'rejectionReason', 'validationReport', 'impactSimulation', 'contentHash',
  -- El acto (resolución, acuerdo del Concejo) se registra al activar, después de la aprobación; luego queda fijo.
  'resolutionType', 'resolutionNumber', 'resolutionDate', 'resolutionSha256', 'approvingAuthority', 'councilAgreement'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APS: una versión de matriz no se elimina' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'BORRADOR' THEN RAISE EXCEPTION 'APS: una versión de matriz nace en BORRADOR' USING ERRCODE = 'P0001'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'BORRADOR' AND (to_jsonb(NEW) - keep) <> (to_jsonb(OLD) - keep) THEN
    RAISE EXCEPTION 'APS: el contenido de una versión de matriz fuera de BORRADOR es inmutable (genere una nueva versión)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('ACTIVA', 'REEMPLAZADA', 'RECHAZADA') AND (NEW."resolutionNumber" IS DISTINCT FROM OLD."resolutionNumber" OR NEW."resolutionSha256" IS DISTINCT FROM OLD."resolutionSha256"
     OR NEW."resolutionDate" IS DISTINCT FROM OLD."resolutionDate" OR (to_jsonb(NEW)->>'councilAgreement') IS DISTINCT FROM (to_jsonb(OLD)->>'councilAgreement')) THEN
    RAISE EXCEPTION 'APS: el acto de una versión activa no se modifica' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'BORRADOR' AND OLD."contentHash" IS DISTINCT FROM NEW."contentHash" THEN
    RAISE EXCEPTION 'APS: la huella de contenido de una versión enviada no cambia' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'BORRADOR' AND NEW.status IN ('PENDIENTE_VALIDACION', 'RECHAZADA'))
    OR (OLD.status = 'PENDIENTE_VALIDACION' AND NEW.status IN ('VALIDADA', 'RECHAZADA'))
    OR (OLD.status = 'VALIDADA' AND NEW.status IN ('APROBADA', 'RECHAZADA'))
    OR (OLD.status = 'APROBADA' AND NEW.status IN ('ACTIVA', 'RECHAZADA'))
    OR (OLD.status = 'ACTIVA' AND NEW.status = 'REEMPLAZADA')) THEN
    RAISE EXCEPTION 'APS: transición de matriz no permitida (% → %)', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('ACTIVA', 'REEMPLAZADA', 'RECHAZADA') AND NEW."validTo" IS DISTINCT FROM OLD."validTo" AND NOT (OLD.status = 'ACTIVA' AND NEW.status = 'REEMPLAZADA') THEN
    RAISE EXCEPTION 'APS: la vigencia de una versión activa solo se cierra al reemplazarla' USING ERRCODE = 'P0001';
  END IF;
  -- Segregación (respaldo en base; la aplicación compara personas por RUN): valida y controla una persona distinta de quien preparó.
  IF NEW.status = 'VALIDADA' AND OLD.status <> 'VALIDADA' AND (NEW."technicalValidatedBy" IS NULL OR lower(NEW."technicalValidatedBy") = lower(NEW."createdBy")) THEN
    RAISE EXCEPTION 'APS: segregación de funciones: valida una persona distinta de quien preparó la matriz (V-14)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'ACTIVA' AND OLD.status <> 'ACTIVA' AND (NEW."controlledBy" IS NULL OR lower(NEW."controlledBy") IN (lower(NEW."createdBy"), lower(coalesce(NEW."technicalValidatedBy", '')))) THEN
    RAISE EXCEPTION 'APS: segregación de funciones: el control de remuneraciones lo ejerce una persona distinta (V-14)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'ACTIVA' AND OLD.status <> 'ACTIVA' AND (NEW."resolutionNumber" IS NULL OR NEW."resolutionSha256" IS NULL) THEN
    RAISE EXCEPTION 'APS: una matriz se activa solo con su resolución y la huella SHA-256 del documento (V-11)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_TABLE_NAME = 'ApsSalaryScale' AND NEW.status = 'ACTIVA' AND OLD.status <> 'ACTIVA' AND (to_jsonb(NEW)->>'councilAgreement') IS NULL THEN
    RAISE EXCEPTION 'APS: la escala de sueldos se activa solo con el acuerdo del Concejo (art. 39 Ley 19.378; V-11)' USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_career_matrix_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsCareerMatrix" FOR EACH ROW EXECUTE FUNCTION aps_matrix_header_guard();
CREATE TRIGGER aps_salary_scale_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsSalaryScale" FOR EACH ROW EXECUTE FUNCTION aps_matrix_header_guard();
-- V-10: una sola versión ACTIVA por entidad y día.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "ApsCareerMatrix" ADD CONSTRAINT "ApsCareerMatrix_no_overlap_active"
  EXCLUDE USING gist ("legalEntityId" WITH =, daterange("validFrom", coalesce("validTo", 'infinity'::date), '[]') WITH &&) WHERE (status = 'ACTIVA');
ALTER TABLE "ApsSalaryScale" ADD CONSTRAINT "ApsSalaryScale_no_overlap_active"
  EXCLUDE USING gist ("legalEntityId" WITH =, daterange("validFrom", coalesce("validTo", 'infinity'::date), '[]') WITH &&) WHERE (status = 'ACTIVA');

-- ── 6. Decisiones de categoría y de nivel (propuesta ≠ aprobación) ────────────────────────────────────
CREATE TABLE "ApsCategoryDecision" (
  "id"                  TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "contractId"          TEXT NOT NULL,
  "employeeId"          TEXT NOT NULL,
  "legalEntityId"       TEXT NOT NULL,
  "categoryId"          TEXT NOT NULL,
  "suggestedCategoryId" TEXT,
  "suggestion"          JSONB,
  "effectiveFrom"       DATE NOT NULL,
  "effectiveTo"         DATE,
  "status"              VARCHAR(20) NOT NULL DEFAULT 'PROPUESTA',
  "basis"               VARCHAR(1000) NOT NULL,
  "resolutionNumber"    VARCHAR(60), "resolutionDate" DATE, "resolutionSha256" VARCHAR(64),
  "proposedBy"          VARCHAR(150) NOT NULL, "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "validatedBy"         VARCHAR(150), "validatedAt" TIMESTAMP(3),
  "approvedBy"          VARCHAR(150), "approvedAt" TIMESTAMP(3),
  "rejectedBy"          VARCHAR(150), "rejectedAt" TIMESTAMP(3), "rejectionReason" VARCHAR(500),
  "supersedesId"        TEXT,
  "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApsCategoryDecision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApsCategoryDecision_status_check" CHECK ("status" IN ('PROPUESTA', 'VALIDADA', 'APROBADA', 'RECHAZADA', 'REEMPLAZADA')),
  CONSTRAINT "ApsCategoryDecision_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCategoryDecision_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCategoryDecision_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCategoryDecision_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ApsEmployeeCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCategoryDecision_suggestedCategoryId_fkey" FOREIGN KEY ("suggestedCategoryId") REFERENCES "ApsEmployeeCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsCategoryDecision_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ApsCategoryDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ApsCategoryDecision_contract_idx" ON "ApsCategoryDecision" ("contractId", "status");
CREATE UNIQUE INDEX "ApsCategoryDecision_one_open_key" ON "ApsCategoryDecision" ("contractId") WHERE status IN ('PROPUESTA', 'VALIDADA');

CREATE TABLE "ApsLevelDecision" (
  "id"                  TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "contractId"          TEXT NOT NULL,
  "employeeId"          TEXT NOT NULL,
  "legalEntityId"       TEXT NOT NULL,
  "categoryDecisionId"  TEXT NOT NULL,
  "careerMatrixId"      TEXT,
  "kind"                VARCHAR(25) NOT NULL,
  "experiencePoints"    DECIMAL(10,4) NOT NULL DEFAULT 0,
  "trainingPoints"      DECIMAL(10,4) NOT NULL DEFAULT 0,
  "totalPoints"         DECIMAL(10,4) NOT NULL DEFAULT 0,
  "recognizedBienniums" INTEGER NOT NULL DEFAULT 0,
  "calculatedLevel"     INTEGER,
  "originLevel"         INTEGER,
  "proposedLevel"       INTEGER NOT NULL,
  "inputs"              JSONB,
  "effectiveFrom"       DATE NOT NULL,
  "effectiveTo"         DATE,
  "status"              VARCHAR(20) NOT NULL DEFAULT 'PROPUESTA',
  "basis"               VARCHAR(1000) NOT NULL,
  "resolutionNumber"    VARCHAR(60), "resolutionDate" DATE, "resolutionSha256" VARCHAR(64),
  "proposedBy"          VARCHAR(150) NOT NULL, "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedBy"          VARCHAR(150), "approvedAt" TIMESTAMP(3),
  "rejectedBy"          VARCHAR(150), "rejectedAt" TIMESTAMP(3), "rejectionReason" VARCHAR(500),
  "supersedesId"        TEXT,
  "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApsLevelDecision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApsLevelDecision_status_check" CHECK ("status" IN ('PROPUESTA', 'APROBADA', 'RECHAZADA', 'REEMPLAZADA')),
  CONSTRAINT "ApsLevelDecision_kind_check" CHECK ("kind" IN ('INGRESO', 'PROMOCION', 'RECONOCIMIENTO_ORIGEN', 'REVISION')),
  CONSTRAINT "ApsLevelDecision_level_check" CHECK ("proposedLevel" BETWEEN 1 AND 15 AND ("calculatedLevel" IS NULL OR "calculatedLevel" BETWEEN 1 AND 15) AND ("originLevel" IS NULL OR "originLevel" BETWEEN 1 AND 15)),
  CONSTRAINT "ApsLevelDecision_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsLevelDecision_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsLevelDecision_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsLevelDecision_categoryDecisionId_fkey" FOREIGN KEY ("categoryDecisionId") REFERENCES "ApsCategoryDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsLevelDecision_careerMatrixId_fkey" FOREIGN KEY ("careerMatrixId") REFERENCES "ApsCareerMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsLevelDecision_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ApsLevelDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ApsLevelDecision_contract_idx" ON "ApsLevelDecision" ("contractId", "status");
CREATE UNIQUE INDEX "ApsLevelDecision_one_open_key" ON "ApsLevelDecision" ("contractId") WHERE status = 'PROPUESTA';

-- ── 7. Determinación del Sueldo Base APS (resultado versionado; nunca digitado) ───────────────────────
CREATE TABLE "ApsSalaryDetermination" (
  "id"                     TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "contractId"             TEXT NOT NULL,
  "employeeId"             TEXT NOT NULL,
  "legalEntityId"          TEXT NOT NULL,
  "asOfDate"               DATE NOT NULL,
  "effectiveFrom"          DATE NOT NULL,
  "effectiveTo"            DATE,
  "mode"                   VARCHAR(12) NOT NULL DEFAULT 'DEFINITIVO',
  "categoryDecisionId"     TEXT,
  "levelDecisionId"        TEXT,
  "categoryCode"           VARCHAR(5),
  "experiencePoints"       DECIMAL(10,4),
  "trainingPoints"         DECIMAL(10,4),
  "totalPoints"            DECIMAL(10,4),
  "calculatedLevel"        INTEGER,
  "approvedLevel"          INTEGER,
  "careerMatrixId"         TEXT,
  "salaryScaleId"          TEXT,
  "sbmnParameterId"        TEXT,
  "algorithmVersion"       VARCHAR(40) NOT NULL,
  "jornadaRule"            VARCHAR(20),
  "roundingRule"           VARCHAR(20),
  "weeklyHours"            INTEGER NOT NULL,
  "fullTimeAmount"         DECIMAL(12,2),
  "applicableAmount"       DECIMAL(12,2),
  "sbmnProportionalAmount" DECIMAL(12,2),
  "primaryCarePct"         DECIMAL(9,4),
  "primaryCareAmount"      DECIMAL(12,2),
  "steps"                  JSONB NOT NULL,
  "blockReasons"           JSONB,
  "status"                 VARCHAR(15) NOT NULL,
  "integration"            VARCHAR(20) NOT NULL DEFAULT 'NO_ENVIADO',
  "inputsHash"             VARCHAR(64) NOT NULL,
  "calculatedBy"           VARCHAR(150) NOT NULL, "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedBy"             VARCHAR(150), "approvedAt" TIMESTAMP(3),
  "controlledBy"           VARCHAR(150), "controlledAt" TIMESTAMP(3),
  "rejectedBy"             VARCHAR(150), "rejectedAt" TIMESTAMP(3), "rejectionReason" VARCHAR(500),
  "supersedesId"           TEXT,
  "updatedAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApsSalaryDetermination_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApsSalaryDetermination_status_check" CHECK ("status" IN ('CALCULADO', 'BLOQUEADO', 'SIMULACION', 'APROBADO', 'CONTROLADO', 'RECHAZADO', 'REEMPLAZADO')),
  CONSTRAINT "ApsSalaryDetermination_mode_check" CHECK ("mode" IN ('DEFINITIVO', 'SIMULACION')),
  CONSTRAINT "ApsSalaryDetermination_integration_check" CHECK ("integration" IN ('NO_ENVIADO', 'ENVIADO', 'PENDIENTE_ANEXO')),
  CONSTRAINT "ApsSalaryDetermination_simulation_check" CHECK ("mode" = 'DEFINITIVO' OR "status" = 'SIMULACION'),
  CONSTRAINT "ApsSalaryDetermination_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_categoryDecisionId_fkey" FOREIGN KEY ("categoryDecisionId") REFERENCES "ApsCategoryDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_levelDecisionId_fkey" FOREIGN KEY ("levelDecisionId") REFERENCES "ApsLevelDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_careerMatrixId_fkey" FOREIGN KEY ("careerMatrixId") REFERENCES "ApsCareerMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_salaryScaleId_fkey" FOREIGN KEY ("salaryScaleId") REFERENCES "ApsSalaryScale"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ApsSalaryDetermination_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ApsSalaryDetermination"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ApsSalaryDetermination_contract_idx" ON "ApsSalaryDetermination" ("contractId", "status");

-- Decisiones y determinaciones: solo el motor/servicio APS escribe; lo aprobado es inmutable; nada se elimina.
CREATE OR REPLACE FUNCTION aps_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep TEXT[] := ARRAY['status', 'updatedAt', 'effectiveTo', 'validatedBy', 'validatedAt', 'approvedBy', 'approvedAt', 'controlledBy', 'controlledAt',
  'rejectedBy', 'rejectedAt', 'rejectionReason', 'resolutionNumber', 'resolutionDate', 'resolutionSha256', 'integration'];
  fixed TEXT[] := ARRAY['APROBADA', 'APROBADO', 'CONTROLADO', 'RECHAZADA', 'RECHAZADO', 'REEMPLAZADA', 'REEMPLAZADO'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APS: % no se elimina (historial)', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  IF NOT aps_engine_on() THEN
    RAISE EXCEPTION 'APS: % solo se registra mediante el servicio de carrera APS', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW) - keep) <> (to_jsonb(OLD) - keep) THEN
    RAISE EXCEPTION 'APS: el contenido de % es inmutable (genere una nueva versión)', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = ANY (fixed) AND NEW.status <> OLD.status AND NOT (OLD.status IN ('APROBADA', 'APROBADO', 'CONTROLADO') AND NEW.status IN ('REEMPLAZADA', 'REEMPLAZADO', 'CONTROLADO')) THEN
    RAISE EXCEPTION 'APS: % en estado % no cambia de estado (%)', TG_TABLE_NAME, OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('APROBADA', 'APROBADO', 'CONTROLADO') AND (NEW."approvedBy" IS DISTINCT FROM OLD."approvedBy" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt") THEN
    RAISE EXCEPTION 'APS: la aprobación registrada no se modifica' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IN ('APROBADA', 'APROBADO') AND OLD.status <> NEW.status THEN
    IF NEW."approvedBy" IS NULL OR lower(NEW."approvedBy") = lower(CASE WHEN TG_TABLE_NAME = 'ApsSalaryDetermination' THEN to_jsonb(NEW)->>'calculatedBy' ELSE to_jsonb(NEW)->>'proposedBy' END) THEN
      RAISE EXCEPTION 'APS: segregación de funciones: aprueba una persona distinta de quien propuso o calculó' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_category_decision_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsCategoryDecision" FOR EACH ROW EXECUTE FUNCTION aps_decision_guard();
CREATE TRIGGER aps_level_decision_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsLevelDecision" FOR EACH ROW EXECUTE FUNCTION aps_decision_guard();
CREATE TRIGGER aps_salary_determination_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsSalaryDetermination" FOR EACH ROW EXECUTE FUNCTION aps_decision_guard();

-- ── 8. F1-07 / cambio de régimen: el sueldo base de un contrato APS no se digita; un contrato no se convierte a/desde APS ─
CREATE OR REPLACE FUNCTION aps_contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE aps_id TEXT;
BEGIN
  SELECT id INTO aps_id FROM "LaborRegime" WHERE code = 'LEY_19378';
  IF aps_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."laborRegimeId" = aps_id AND NEW."baseSalary" <> 0 AND NOT aps_engine_on() THEN
      RAISE EXCEPTION 'APS: el Sueldo Base APS no se pacta ni se digita: se determina desde la carrera funcionaria y la escala aprobada (registre el contrato con sueldo base 0)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."laborRegimeId" IS DISTINCT FROM OLD."laborRegimeId" AND (NEW."laborRegimeId" = aps_id OR OLD."laborRegimeId" = aps_id) THEN
    RAISE EXCEPTION 'APS: un contrato no se convierte a ni desde la Ley 19.378 cambiando su régimen; termine el vínculo y formalice una nueva contratación (o acredite la excepción legal en un procedimiento formal)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."laborRegimeId" = aps_id AND NEW."baseSalary" IS DISTINCT FROM OLD."baseSalary" AND NOT aps_engine_on() THEN
    RAISE EXCEPTION 'APS: el Sueldo Base APS del contrato solo lo actualiza una determinación aprobada y controlada' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_contract_guard BEFORE INSERT OR UPDATE ON "Contract" FOR EACH ROW EXECUTE FUNCTION aps_contract_guard();

-- F1-07 / F1-12: los montos y el nivel del perfil APS los copia el servicio desde las decisiones y la determinación aprobadas.
CREATE OR REPLACE FUNCTION aps_contract_profile_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APS: un perfil APS no se elimina (está versionado)' USING ERRCODE = 'P0001';
  END IF;
  IF NOT aps_engine_on() THEN
    RAISE EXCEPTION 'APS: el perfil APS lo versiona el servicio de carrera APS (nivel y montos no se digitan)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_contract_profile_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsContractProfile" FOR EACH ROW EXECUTE FUNCTION aps_contract_profile_guard();

-- ── 9. F1-05: bitácora APS con cadena de hash (append-only) ───────────────────────────────────────────
CREATE TABLE "ApsCareerAudit" (
  "id"        BIGSERIAL NOT NULL,
  "at"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actor"     VARCHAR(150) NOT NULL,
  "action"    VARCHAR(60) NOT NULL,
  "entity"    VARCHAR(60) NOT NULL,
  "entityId"  TEXT NOT NULL,
  "employeeId" TEXT,
  "payload"   JSONB,
  "prevHash"  VARCHAR(64),
  "hash"      VARCHAR(64) NOT NULL DEFAULT '',
  CONSTRAINT "ApsCareerAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ApsCareerAudit_entity_idx" ON "ApsCareerAudit" ("entity", "entityId");
CREATE OR REPLACE FUNCTION aps_audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('aps_career_audit'));
  SELECT hash INTO prev FROM "ApsCareerAudit" ORDER BY id DESC LIMIT 1;
  NEW."prevHash" := prev;
  NEW."hash" := encode(sha256(convert_to(coalesce(prev, '') || '|' || NEW."actor" || '|' || NEW."action" || '|' || NEW."entity" || '|' || NEW."entityId" || '|' || coalesce(NEW."payload"::text, '') || '|' || to_char(NEW."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS'), 'UTF8')), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER aps_audit_chain BEFORE INSERT ON "ApsCareerAudit" FOR EACH ROW EXECUTE FUNCTION aps_audit_chain();
CREATE TRIGGER aps_audit_append_only BEFORE UPDATE OR DELETE ON "ApsCareerAudit" FOR EACH ROW EXECUTE FUNCTION aps_append_only();

-- ── 10. Ficha contractual APS (MREG): «Remuneración base pactada» no aplica a APS; nivel y sueldo base se determinan ─
UPDATE "ContractRegimeField" f SET "isActive" = FALSE,
  note = 'APS-01: no aplica a la Ley 19.378. El Sueldo Base APS se determina (categoría aprobada → nivel aprobado → escala aprobada → jornada); el contrato se registra con 0 y lo actualiza la determinación aprobada y controlada'
FROM "ContractRegimeProfile" p JOIN "LaborRegime" l ON l.id = p."laborRegimeId"
WHERE f."profileId" = p.id AND l.code = 'LEY_19378' AND f."fieldCode" = 'REMUNERACION_BASE';
UPDATE "ContractRegimeField" f SET requirement = 'OPCIONAL', storage = 'ApsLevelDecision.proposedLevel (APROBADA)',
  note = 'APS-01: resultado de la carrera funcionaria (decisión de nivel aprobada por una persona distinta de quien propone); solo lectura en la ficha'
FROM "ContractRegimeProfile" p JOIN "LaborRegime" l ON l.id = p."laborRegimeId"
WHERE f."profileId" = p.id AND l.code = 'LEY_19378' AND f."fieldCode" = 'NIVEL';
UPDATE "ContractRegimeField" f SET requirement = 'OPCIONAL', storage = 'ApsCategoryDecision.categoryId (APROBADA)',
  note = 'APS-01: propuesta automática (profesión) → validación técnica → aprobación; la sugerencia no equivale a aprobación'
FROM "ContractRegimeProfile" p JOIN "LaborRegime" l ON l.id = p."laborRegimeId"
WHERE f."profileId" = p.id AND l.code = 'LEY_19378' AND f."fieldCode" = 'CATEGORIA_FUNCIONARIA';
UPDATE "ContractRegimeField" f SET storage = 'ApsSalaryDetermination (APROBADO + CONTROLADO)',
  note = 'APS-01: Determinación del Sueldo Base APS y Asignación de Atención Primaria (100%, art. 25), solo lectura'
FROM "ContractRegimeProfile" p JOIN "LaborRegime" l ON l.id = p."laborRegimeId"
WHERE f."profileId" = p.id AND l.code = 'LEY_19378' AND f."fieldCode" = 'ANTECEDENTES_APS';

-- ── 11. Permisos, roles e incompatibilidades (ningún usuario queda asignado) ──────────────────────────
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_aps_view', 'aps.view', 'Consultar carrera funcionaria APS', 'APS', 'Consulta de matrices, decisiones, capacitación y determinaciones APS', CURRENT_TIMESTAMP),
('perm_aps_manage', 'aps.manage', 'Registrar antecedentes APS', 'APS', 'Registrar capacitación, años de control y propuestas de categoría (operador)', CURRENT_TIMESTAMP),
('perm_aps_matrix_prepare', 'aps.matrix.prepare', 'Preparar versiones de matrices APS', 'APS', 'Preparar borradores de la Matriz de carrera y de la Escala de sueldos (no aprueba)', CURRENT_TIMESTAMP),
('perm_aps_training_validate', 'aps.training.validate', 'Validar técnicamente capacitación APS', 'APS', 'Responsable Técnico de Capacitación APS: valida el antecedente individual', CURRENT_TIMESTAMP),
('perm_aps_training_recognize', 'aps.training.recognize', 'Reconocer capacitación APS', 'APS', 'Responsable de Carrera: reconoce el puntaje calculado por el motor', CURRENT_TIMESTAMP),
('perm_aps_category_validate', 'aps.category.validate', 'Validar categoría funcionaria APS', 'APS', 'Validación técnica de la propuesta de categoría', CURRENT_TIMESTAMP),
('perm_aps_category_approve', 'aps.category.approve', 'Aprobar categoría funcionaria APS', 'APS', 'Autoridad: aprueba la categoría con su acto', CURRENT_TIMESTAMP),
('perm_aps_level_propose', 'aps.level.propose', 'Proponer nivel de carrera APS', 'APS', 'Responsable de Carrera: propone el nivel desde la matriz activa', CURRENT_TIMESTAMP),
('perm_aps_level_approve', 'aps.level.approve', 'Aprobar nivel de carrera APS', 'APS', 'Autoridad: aprueba el nivel con su acto', CURRENT_TIMESTAMP),
('perm_aps_matrix_validate', 'aps.matrix.validate', 'Validar técnicamente matrices APS', 'APS', 'Validación técnica de la Matriz de carrera y de la Escala de sueldos', CURRENT_TIMESTAMP),
('perm_aps_matrix_approve_l1', 'aps.matrix.approve.l1', 'Aprobar matrices APS (nivel 1)', 'APS', 'Primer nivel de aprobación administrativa de matrices', CURRENT_TIMESTAMP),
('perm_aps_matrix_approve_l2', 'aps.matrix.approve.l2', 'Aprobar matrices APS (nivel 2)', 'APS', 'Segundo nivel de aprobación administrativa de matrices', CURRENT_TIMESTAMP),
('perm_aps_salary_approve', 'aps.salary.approve', 'Aprobar determinación del sueldo base APS', 'APS', 'Aprueba la determinación calculada por el motor', CURRENT_TIMESTAMP),
('perm_exp_certify', 'people.experience.certify', 'Certificar antecedentes de experiencia (Bienios)', 'PEOPLE', 'Declara que el antecedente cuenta con documentación de respaldo (persona distinta de quien registró)', CURRENT_TIMESTAMP),
('perm_exp_approve', 'people.experience.approve', 'Aprobar antecedentes de experiencia (Bienios)', 'PEOPLE', 'Aprobación administrativa del reconocimiento (persona distinta de quien registró y certificó)', CURRENT_TIMESTAMP),
('perm_aps_remuneration_control', 'aps.remuneration.control', 'Control de remuneraciones APS', 'APS', 'Control del impacto económico antes de activar matrices o integrar determinaciones', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_aps_operador', 'APS_OPERADOR', 'Operador APS', 'Registra antecedentes y prepara borradores; no valida ni aprueba', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_aps_tecnico', 'APS_RESPONSABLE_TECNICO', 'Responsable Técnico de Capacitación APS', 'Valida técnicamente capacitación y categorías (designado por acto de la entidad)', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_aps_carrera', 'APS_RESPONSABLE_CARRERA', 'Responsable de Carrera Funcionaria APS', 'Reconoce puntajes, propone niveles y valida matrices', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_aps_autoridad', 'APS_AUTORIDAD', 'Autoridad aprobadora APS', 'Aprueba categorías, niveles, matrices (dos niveles, personas distintas) y determinaciones', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_aps_control', 'APS_CONTROL_REMUNERACIONES', 'Control de Remuneraciones APS', 'Controla el impacto económico antes de activar matrices e integrar determinaciones', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM (VALUES
  ('APS_OPERADOR', 'aps.view'), ('APS_OPERADOR', 'aps.manage'), ('APS_OPERADOR', 'aps.matrix.prepare'),
  ('APS_RESPONSABLE_TECNICO', 'aps.view'), ('APS_RESPONSABLE_TECNICO', 'aps.training.validate'), ('APS_RESPONSABLE_TECNICO', 'aps.category.validate'),
  ('APS_RESPONSABLE_CARRERA', 'people.experience.certify'), ('APS_AUTORIDAD', 'people.experience.approve'),
  ('APS_RESPONSABLE_CARRERA', 'aps.view'), ('APS_RESPONSABLE_CARRERA', 'aps.training.recognize'), ('APS_RESPONSABLE_CARRERA', 'aps.level.propose'), ('APS_RESPONSABLE_CARRERA', 'aps.matrix.validate'),
  ('APS_AUTORIDAD', 'aps.view'), ('APS_AUTORIDAD', 'aps.category.approve'), ('APS_AUTORIDAD', 'aps.level.approve'), ('APS_AUTORIDAD', 'aps.matrix.approve.l1'), ('APS_AUTORIDAD', 'aps.matrix.approve.l2'), ('APS_AUTORIDAD', 'aps.salary.approve'),
  ('APS_CONTROL_REMUNERACIONES', 'aps.view'), ('APS_CONTROL_REMUNERACIONES', 'aps.remuneration.control')
) v(role, perm)
JOIN "AccessRole" r ON r.code = v.role JOIN "AccessPermission" p ON p.code = v.perm
ON CONFLICT DO NOTHING;

INSERT INTO seg_rol_incompatible (id, "roleAId", "roleBId", reason, active, "createdBy", "createdAt", "updatedAt")
SELECT 'inc_aps_' || md5(v.a || v.b), a.id, b.id, v.reason, TRUE, 'migracion:APS-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('APS_OPERADOR', 'APS_RESPONSABLE_TECNICO', 'Quien registra antecedentes APS no los valida técnicamente'),
  ('APS_OPERADOR', 'APS_RESPONSABLE_CARRERA', 'Quien registra antecedentes APS no reconoce puntajes ni propone niveles'),
  ('APS_OPERADOR', 'APS_AUTORIDAD', 'Quien registra antecedentes o prepara matrices APS no los aprueba'),
  ('APS_OPERADOR', 'APS_CONTROL_REMUNERACIONES', 'Quien registra antecedentes APS no controla su impacto económico'),
  ('APS_RESPONSABLE_TECNICO', 'APS_AUTORIDAD', 'La validación técnica y la aprobación son funciones separadas'),
  ('APS_RESPONSABLE_CARRERA', 'APS_AUTORIDAD', 'Quien propone el nivel o valida la matriz no la aprueba'),
  ('APS_CONTROL_REMUNERACIONES', 'APS_AUTORIDAD', 'Quien aprueba no controla el impacto económico de su propia decisión'),
  ('SYSTEM_ADMIN', 'APS_AUTORIDAD', 'Quien administra la seguridad no aprueba decisiones de carrera APS'),
  ('SYSTEM_ADMIN', 'APS_CONTROL_REMUNERACIONES', 'Quien administra la seguridad no controla operaciones económicas'),
  ('SYSTEM_ADMIN', 'APS_RESPONSABLE_TECNICO', 'Quien administra la seguridad no valida antecedentes APS'),
  ('SYSTEM_ADMIN', 'APS_RESPONSABLE_CARRERA', 'Quien administra la seguridad no reconoce puntajes APS')
) v(a, b, reason)
JOIN "AccessRole" a ON a.code = v.a JOIN "AccessRole" b ON b.code = v.b
WHERE NOT EXISTS (SELECT 1 FROM seg_rol_incompatible i WHERE (i."roleAId" = a.id AND i."roleBId" = b.id) OR (i."roleAId" = b.id AND i."roleBId" = a.id));

-- ── 12. Parámetros legales APS en BORRADOR (no aprobados; los aprueba una persona con su verificación) ─
-- Valores leídos del texto literal (LeyChile, 20-11-2026; especificación v2.0 §0.4, §8.1 y §29.1). Sin montos (SBMN, escalas).
INSERT INTO "LegalParameter"(id, "parameterCode", "parameterName", category, "numericValue", "effectiveFrom", "legalReference", "articleNumber", version, "isActive", "scopeKey", unit, periodicity, status, "isExample",
  "sourceName", "sourceUrl", "verificationNotes", "normativeStatus", "loadBatch", "createdBy", "updatedBy", "updatedAt", "laborRegimeId")
SELECT gen_random_uuid()::text, v.code, v.name, 'APS_CARRERA', v.value, DATE '1995-11-22', v.law, v.art, 1, TRUE, 'GLOBAL', v.unit, 'RANGE', 'DRAFT', FALSE,
  v.src, 'https://www.bcn.cl/leychile', 'APS-01: valor del texto literal leído en LeyChile (20-11-2026). BORRADOR: requiere verificación normativa y aprobación por una persona; la fecha de inicio de vigencia debe confirmarse (PVJ-01).',
  'UNVERIFIED', 'APS-01-2026-11-22', 'migracion:APS-01', 'migracion:APS-01', CURRENT_TIMESTAMP, (SELECT id FROM "LaborRegime" WHERE code = 'LEY_19378')
FROM (VALUES
  ('APS_CAP_DUR_MENOS_16H', 'Capacitación APS — puntaje por duración: menos de 16 horas', 25::numeric, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_DUR_17_24H', 'Capacitación APS — puntaje por duración: entre 17 y 24 horas', 45, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_DUR_25_32H', 'Capacitación APS — puntaje por duración: entre 25 y 32 horas', 65, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_DUR_33_40H', 'Capacitación APS — puntaje por duración: entre 33 y 40 horas', 80, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_DUR_41_79H', 'Capacitación APS — puntaje por duración: entre 41 y 79 horas', 90, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_DUR_80H_MAS', 'Capacitación APS — puntaje por duración: 80 horas o más', 100, 'DS 1.889/1995', '51', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_EVAL_MINIMA', 'Capacitación APS — factor de evaluación mínima', 0.4, 'DS 1.889/1995', '52', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_EVAL_MEDIA', 'Capacitación APS — factor de evaluación media', 0.7, 'DS 1.889/1995', '52', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_EVAL_MAXIMA', 'Capacitación APS — factor de evaluación máxima', 1.0, 'DS 1.889/1995', '52', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_TEC_BAJO', 'Capacitación APS — factor de nivel técnico bajo', 1.0, 'DS 1.889/1995', '53', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_TEC_MEDIO', 'Capacitación APS — factor de nivel técnico medio', 1.1, 'DS 1.889/1995', '53', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_TEC_ALTO', 'Capacitación APS — factor de nivel técnico alto', 1.2, 'DS 1.889/1995', '53', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_TOPE_ANUAL', 'Capacitación APS — tope anual de puntaje computable', 150, 'DS 1.889/1995', '54', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_CAP_TOPE_CARRERA', 'Capacitación APS — tope de puntaje de capacitación en la carrera', 4500, 'DS 1.889/1995', '54', 'INDICE', 'Decreto 1.889 de 1995 (Salud)'),
  ('APS_ASIG_ATENCION_PRIMARIA_PCT', 'Asignación de Atención Primaria Municipal — porcentaje sobre el sueldo base', 100, 'Ley 19.378', '25', 'PCT', 'Ley 19.378 (Estatuto de Atención Primaria de Salud Municipal)')
) v(code, name, value, law, art, unit, src)
WHERE NOT EXISTS (SELECT 1 FROM "LegalParameter" x WHERE x."parameterCode" = v.code);

-- ── 13. Actividades de capacitación: la validación técnica la registra el servicio APS; lo validado no se altera ─
CREATE OR REPLACE FUNCTION aps_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF aps_engine_on() THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'VALIDADA' THEN RAISE EXCEPTION 'APS: una actividad validada no se elimina' USING ERRCODE = 'P0001'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.status = 'VALIDADA' AND (TG_OP = 'INSERT' OR OLD.status <> 'VALIDADA') THEN
    RAISE EXCEPTION 'APS: la validación técnica de una actividad la registra el Responsable Técnico APS mediante el servicio de carrera' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'VALIDADA' AND (NEW.status <> OLD.status OR NEW."pedagogicalHours" <> OLD."pedagogicalHours" OR NEW."technicalLevelId" <> OLD."technicalLevelId"
     OR NEW."institutionId" <> OLD."institutionId" OR NEW."includedInMunicipalProgram" <> OLD."includedInMunicipalProgram"
     OR NEW."minimumAttendance" IS DISTINCT FROM OLD."minimumAttendance" OR NEW."evaluationRequired" <> OLD."evaluationRequired"
     OR NEW."startDate" IS DISTINCT FROM OLD."startDate" OR NEW."endDate" IS DISTINCT FROM OLD."endDate") THEN
    RAISE EXCEPTION 'APS: una actividad validada no cambia sus datos técnicos; registre una nueva edición para validarla' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_activity_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApsTrainingActivity" FOR EACH ROW EXECUTE FUNCTION aps_activity_guard();

-- ── 14. F1-07: ni anexos ni eventos con fecha cambian el Sueldo Base APS (solo la determinación aprobada y controlada) ─
CREATE OR REPLACE FUNCTION aps_dated_salary_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid TEXT;
BEGIN
  IF aps_engine_on() THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'AgreementEventValue' THEN
    IF coalesce(NEW."imputationTarget", '') <> 'CONTRACT_BASE_SALARY' THEN RETURN NEW; END IF;
    cid := coalesce(NEW."contractId", (SELECT a."contractId" FROM "ContractAnnex" a WHERE a.id = NEW."contractAnnexId"));
  ELSE
    IF NEW."fieldCode" <> 'BASE_SALARY' THEN RETURN NEW; END IF;
    SELECT e."contractId" INTO cid FROM "EmployeeEvent" e WHERE e.id = NEW."employeeEventId";
  END IF;
  IF EXISTS (SELECT 1 FROM "Contract" c JOIN "LaborRegime" l ON l.id = c."laborRegimeId" WHERE c.id = cid AND l.code = 'LEY_19378') THEN
    RAISE EXCEPTION 'APS: el Sueldo Base APS no se modifica por anexo ni por evento; lo determina la carrera funcionaria con la escala aprobada' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_annex_salary_guard BEFORE INSERT OR UPDATE ON "AgreementEventValue" FOR EACH ROW EXECUTE FUNCTION aps_dated_salary_guard();
CREATE TRIGGER aps_event_salary_guard BEFORE INSERT OR UPDATE ON "EmployeeEventChange" FOR EACH ROW EXECUTE FUNCTION aps_dated_salary_guard();

-- ── 15. Aprobación en dos niveles: nuevos sujetos APS (matriz de carrera y escala de sueldos) ───────────────
ALTER TABLE "aprobacion_dos_niveles" DROP CONSTRAINT "aprobacion_dos_niveles_subjectType_check";
ALTER TABLE "aprobacion_dos_niveles" ADD CONSTRAINT "aprobacion_dos_niveles_subjectType_check"
  CHECK ("subjectType" IN ('LOTE_BANCO', 'PAGO_EXTRA', 'DECLARACION', 'HON_EXTRA', 'APS_MATRIZ_CARRERA', 'APS_ESCALA_SUELDOS'));
