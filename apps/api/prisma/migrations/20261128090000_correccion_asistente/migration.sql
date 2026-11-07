-- Asistente de nóminas de corrección (COR-01). Solo agrega estructuras: no modifica ni borra
-- datos existentes, ni el motor de remuneraciones, ni liquidaciones históricas.
--   * nomina_correccion_colaborador: colaboradores incluidos en la corrección (etapa 2).
--   * nomina_correccion_circuito / _nivel: circuito de aprobación configurable (mínimo 2 niveles).
--   * nomina_correccion_aprobacion: decisiones por nivel, ligadas a la ejecución de cálculo aprobada (inmutable).
--   * nomina_correccion_bitacora: usuario, fecha y hora, motivo, operación y resultado (inmutable).
--   * Guarda en PayrollProcess: una corrección solo pasa a APPROVED con ≥ 2 aprobaciones de personas
--     distintas sobre su última ejecución, sin rechazos; y a lo más una corrección abierta por nómina regular.

CREATE TABLE "nomina_correccion_colaborador" (
  "id"         TEXT PRIMARY KEY,
  "processId"  TEXT NOT NULL REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "employeeId" TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "addedBy"    VARCHAR(150) NOT NULL,
  "addedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "nomina_correccion_colaborador_uq" UNIQUE ("processId", "employeeId")
);

CREATE TABLE "nomina_correccion_circuito" (
  "id"            TEXT PRIMARY KEY,
  "legalEntityId" TEXT REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "name"          VARCHAR(150) NOT NULL,
  "active"        BOOLEAN NOT NULL DEFAULT true,
  "createdBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedBy"     VARCHAR(150),
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Un circuito activo por empleador (y uno común, sin empleador).
CREATE UNIQUE INDEX "nomina_correccion_circuito_activo_uq" ON "nomina_correccion_circuito" (COALESCE("legalEntityId", '*')) WHERE "active";

CREATE TABLE "nomina_correccion_circuito_nivel" (
  "id"             TEXT PRIMARY KEY,
  "circuitId"      TEXT NOT NULL REFERENCES "nomina_correccion_circuito"("id") ON DELETE CASCADE,
  "level"          INTEGER NOT NULL CHECK ("level" BETWEEN 1 AND 9),
  "label"          VARCHAR(100) NOT NULL,
  "permissionCode" VARCHAR(120) NOT NULL,
  CONSTRAINT "nomina_correccion_circuito_nivel_uq" UNIQUE ("circuitId", "level")
);

CREATE TABLE "nomina_correccion_aprobacion" (
  "id"         TEXT PRIMARY KEY,
  "processId"  TEXT NOT NULL REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "runId"      TEXT NOT NULL REFERENCES "PayrollRun"("id") ON DELETE RESTRICT,
  "circuitId"  TEXT NOT NULL REFERENCES "nomina_correccion_circuito"("id") ON DELETE RESTRICT,
  "level"      INTEGER NOT NULL,
  "levelLabel" VARCHAR(100) NOT NULL,
  "decision"   VARCHAR(10) NOT NULL CHECK ("decision" IN ('APROBADA', 'RECHAZADA')),
  "userId"     TEXT NOT NULL,
  "userEmail"  VARCHAR(150) NOT NULL,
  "comment"    VARCHAR(500),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Un nivel se decide una vez por ejecución y una persona decide a lo más un nivel de la misma ejecución.
  CONSTRAINT "nomina_correccion_aprobacion_nivel_uq" UNIQUE ("runId", "level"),
  CONSTRAINT "nomina_correccion_aprobacion_usuario_uq" UNIQUE ("runId", "userId")
);
CREATE INDEX "nomina_correccion_aprobacion_proc_idx" ON "nomina_correccion_aprobacion" ("processId", "createdAt");

CREATE TABLE "nomina_correccion_bitacora" (
  "id"        TEXT PRIMARY KEY,
  "processId" TEXT REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "operation" VARCHAR(40) NOT NULL,
  "result"    VARCHAR(10) NOT NULL CHECK ("result" IN ('OK', 'ERROR')),
  "userId"    TEXT,
  "userEmail" VARCHAR(150) NOT NULL,
  "reason"    VARCHAR(500),
  "detail"    JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "nomina_correccion_bitacora_proc_idx" ON "nomina_correccion_bitacora" ("processId", "createdAt");

-- Inmutabilidad de aprobaciones y bitácora.
CREATE OR REPLACE FUNCTION nomina_correccion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PAYROLL_GUARD: % es un registro inmutable (no se modifica ni elimina)', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "nomina_correccion_aprobacion_inmutable" BEFORE UPDATE OR DELETE ON "nomina_correccion_aprobacion"
  FOR EACH ROW EXECUTE FUNCTION nomina_correccion_inmutable();
CREATE TRIGGER "nomina_correccion_bitacora_inmutable" BEFORE UPDATE OR DELETE ON "nomina_correccion_bitacora"
  FOR EACH ROW EXECUTE FUNCTION nomina_correccion_inmutable();

-- Selección: solo en correcciones abiertas a cálculo (DRAFT/CALCULATED); nunca se edita una fila.
CREATE OR REPLACE FUNCTION nomina_correccion_colaborador_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid text; ok boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'PAYROLL_GUARD: la selección de colaboradores no se modifica; agregue o retire'; END IF;
  pid := CASE WHEN TG_OP = 'DELETE' THEN OLD."processId" ELSE NEW."processId" END;
  SELECT p."type" = 'CORRECTION' AND p."status" IN ('DRAFT', 'CALCULATED') INTO ok FROM "PayrollProcess" p WHERE p."id" = pid;
  IF NOT COALESCE(ok, false) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: solo se seleccionan colaboradores en una corrección en borrador o calculada';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "nomina_correccion_colaborador_guard" BEFORE INSERT OR UPDATE OR DELETE ON "nomina_correccion_colaborador"
  FOR EACH ROW EXECUTE FUNCTION nomina_correccion_colaborador_guard();

-- Aprobación: segregación de funciones también en la base (quien solicitó o calculó no aprueba).
CREATE OR REPLACE FUNCTION nomina_correccion_aprobacion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; r record;
BEGIN
  SELECT * INTO p FROM "PayrollProcess" WHERE "id" = NEW."processId";
  SELECT * INTO r FROM "PayrollRun" WHERE "id" = NEW."runId";
  IF p."type" <> 'CORRECTION' OR p."status" <> 'CALCULATED' THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: solo se aprueba una corrección calculada';
  END IF;
  IF r."processId" IS DISTINCT FROM NEW."processId" THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la ejecución aprobada no pertenece a la corrección';
  END IF;
  IF lower(NEW."userEmail") = lower(COALESCE(p."createdBy", '')) OR lower(NEW."userEmail") = lower(COALESCE(r."createdBy", '')) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: quien solicita o calcula la corrección no puede aprobarla';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "nomina_correccion_aprobacion_guard" BEFORE INSERT ON "nomina_correccion_aprobacion"
  FOR EACH ROW EXECUTE FUNCTION nomina_correccion_aprobacion_guard();

-- PayrollProcess: CALCULATED → APPROVED de una corrección exige el circuito cumplido.
CREATE OR REPLACE FUNCTION payroll_correction_approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_run text; approvals int; rejections int;
BEGIN
  IF NEW."type" = 'CORRECTION' AND OLD."status" = 'CALCULATED' AND NEW."status" = 'APPROVED' THEN
    SELECT "id" INTO last_run FROM "PayrollRun"
      WHERE "processId" = NEW."id" AND "status" IN ('COMPLETED', 'COMPLETED_WITH_ERRORS')
      ORDER BY "runNumber" DESC, "createdAt" DESC LIMIT 1;
    SELECT count(DISTINCT "userId") FILTER (WHERE "decision" = 'APROBADA'), count(*) FILTER (WHERE "decision" = 'RECHAZADA')
      INTO approvals, rejections FROM "nomina_correccion_aprobacion" WHERE "runId" = last_run;
    IF last_run IS NULL OR approvals < 2 OR rejections > 0 THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: la corrección requiere al menos dos aprobaciones de personas distintas sobre su último cálculo';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayrollProcess_correction_approval_guard" BEFORE UPDATE ON "PayrollProcess"
  FOR EACH ROW EXECUTE FUNCTION payroll_correction_approval_guard();

-- A lo más una corrección abierta (borrador, calculada o aprobada) por nómina regular: se continúa, no se duplica.
CREATE UNIQUE INDEX "PayrollProcess_one_open_correction" ON "PayrollProcess" ("regularProcessId")
  WHERE "type" = 'CORRECTION' AND "status" IN ('DRAFT', 'CALCULATED', 'APPROVED');

-- Circuito común por defecto: 2 niveles (configurable por empleador).
INSERT INTO "nomina_correccion_circuito" ("id", "legalEntityId", "name", "active", "createdBy") VALUES
('corr_circ_comun', NULL, 'Circuito común de correcciones', true, 'migracion');
INSERT INTO "nomina_correccion_circuito_nivel" ("id", "circuitId", "level", "label", "permissionCode") VALUES
('corr_circ_comun_n1', 'corr_circ_comun', 1, 'Revisión de remuneraciones', 'payroll.correction.review'),
('corr_circ_comun_n2', 'corr_circ_comun', 2, 'Aprobación de jefatura', 'payroll.correction.approve');

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_corr_request', 'payroll.correction.request', 'Solicitar y calcular correcciones', 'PAYROLL', 'Crear correcciones, seleccionar colaboradores y calcular diferencias', CURRENT_TIMESTAMP),
('perm_corr_review', 'payroll.correction.review', 'Revisar correcciones (nivel 1)', 'PAYROLL', 'Primer nivel del circuito de aprobación de correcciones', CURRENT_TIMESTAMP),
('perm_corr_approve', 'payroll.correction.approve', 'Aprobar correcciones (nivel 2)', 'PAYROLL', 'Segundo nivel del circuito de aprobación de correcciones', CURRENT_TIMESTAMP),
('perm_corr_close', 'payroll.correction.close', 'Cerrar correcciones aprobadas', 'PAYROLL', 'Cierre definitivo de una corrección aprobada', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code = 'SYSTEM_ADMIN' AND p.code LIKE 'payroll.correction.%')
   OR (r.code = 'PAYROLL_OPERATOR' AND p.code = 'payroll.correction.request')
ON CONFLICT DO NOTHING;
