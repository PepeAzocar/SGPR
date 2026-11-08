-- Regularización autorizada de antecedentes previsionales de períodos aprobados o cerrados.
-- No modifica nóminas, liquidaciones, pagos ni antecedentes existentes.

-- 1) Tramo reemplazado por una regularización: se conserva, fuera de vigencias y de la nómina futura.
ALTER TYPE "AffiliationStatus" ADD VALUE IF NOT EXISTS 'REGULARIZED';
ALTER TYPE "PensionSavingStatus" ADD VALUE IF NOT EXISTS 'REGULARIZED';

-- 2) Permisos.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_reg_request', 'payroll.regularization.request', 'Solicitar regularizaciones', 'PAYROLL', 'Crear, simular y enviar solicitudes de regularización', CURRENT_TIMESTAMP),
('perm_reg_review', 'payroll.regularization.review', 'Revisar regularizaciones (nivel 1)', 'PAYROLL', 'Primer nivel de aprobación de regularizaciones', CURRENT_TIMESTAMP),
('perm_reg_approve', 'payroll.regularization.approve', 'Aprobar regularizaciones (nivel 2)', 'PAYROLL', 'Segundo nivel de aprobación de regularizaciones', CURRENT_TIMESTAMP),
('perm_reg_reconcile', 'payroll.regularization.reconcile', 'Conciliar regularizaciones', 'PAYROLL', 'Conciliar diferencias y gestionar impactos en declaraciones y documentos', CURRENT_TIMESTAMP),
('perm_reg_config', 'payroll.regularization.config', 'Configurar regularizaciones', 'PAYROLL', 'Responsables por nivel y políticas de antigüedad', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code = 'SYSTEM_ADMIN' AND p.code LIKE 'payroll.regularization.%')
   OR (r.code = 'PAYROLL_OPERATOR' AND p.code = 'payroll.regularization.request')
ON CONFLICT DO NOTHING;

-- 3) Responsables por nivel (dos niveles fijos; sin usuarios indicados rige solo el permiso).
CREATE TABLE "regularizacion_nivel" (
  "level"              INTEGER PRIMARY KEY CHECK ("level" IN (1, 2)),
  "label"              VARCHAR(100) NOT NULL,
  "permissionCode"     VARCHAR(80) NOT NULL,
  "responsibleUserIds" TEXT[] NOT NULL DEFAULT '{}',
  "updatedBy"          VARCHAR(150),
  "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "regularizacion_nivel" ("level", "label", "permissionCode") VALUES
(1, 'Revisión de remuneraciones', 'payroll.regularization.review'),
(2, 'Aprobación de jefatura', 'payroll.regularization.approve');

-- 4) Política de antigüedad por tipo. Sin plazo legal cargado: blockMonths nulo y validated = false hasta su validación.
CREATE TABLE "regularizacion_politica" (
  "category"       VARCHAR(30) PRIMARY KEY,
  "warnMonths"     INTEGER NOT NULL CHECK ("warnMonths" >= 0),
  "blockMonths"    INTEGER CHECK ("blockMonths" IS NULL OR "blockMonths" >= 0),
  "legalReference" VARCHAR(300),
  "validated"      BOOLEAN NOT NULL DEFAULT false,
  "updatedBy"      VARCHAR(150),
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "regularizacion_politica" ("category", "warnMonths") VALUES ('AFP', 12), ('SALUD', 12), ('APV', 12), ('COTIZACION_VOLUNTARIA', 12);

-- 5) Solicitud.
CREATE TABLE "regularizacion_solicitud" (
  "id"                TEXT PRIMARY KEY,
  "number"            SERIAL UNIQUE,
  "employeeId"        TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"     TEXT NOT NULL,
  "sourceType"        VARCHAR(30) NOT NULL CHECK ("sourceType" IN ('EMPLOYEE_AFP', 'HEALTH_AFFILIATION', 'PENSION_SAVING')),
  "sourceId"          TEXT NOT NULL,
  "category"          VARCHAR(30) NOT NULL,
  "periodFrom"        TIMESTAMP(3) NOT NULL,
  "periodTo"          TIMESTAMP(3),
  "before"            JSONB NOT NULL,
  "proposed"          JSONB NOT NULL,
  "reason"            VARCHAR(500) NOT NULL,
  "status"            VARCHAR(20) NOT NULL DEFAULT 'BORRADOR',
  "antiquityMonths"   INTEGER NOT NULL DEFAULT 0,
  "antiquityAck"      BOOLEAN NOT NULL DEFAULT false,
  "supportDocumentId" TEXT,
  "simulation"        JSONB,
  "simulatedAt"       TIMESTAMP(3),
  "sourceVersion"     VARCHAR(40) NOT NULL,
  "requestedBy"       VARCHAR(150) NOT NULL,
  "requestedByUserId" TEXT NOT NULL,
  "appliedAt"         TIMESTAMP(3),
  "appliedBy"         VARCHAR(150),
  "newRecordIds"      TEXT[] NOT NULL DEFAULT '{}',
  "retroactivityIds"  TEXT[] NOT NULL DEFAULT '{}',
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regularizacion_estado_ck" CHECK ("status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADA','APLICADA','EN_CORRECCION','EN_CONCILIACION','CONCILIADA','RECHAZADA','ANULADA')),
  CONSTRAINT "regularizacion_rango_ck" CHECK ("periodTo" IS NULL OR "periodTo" >= "periodFrom")
);
CREATE INDEX "regularizacion_solicitud_estado_idx" ON "regularizacion_solicitud" ("status", "createdAt");
CREATE INDEX "regularizacion_solicitud_colaborador_idx" ON "regularizacion_solicitud" ("employeeId");
-- Una sola solicitud en curso por antecedente: evita regularizar y pagar dos veces lo mismo.
CREATE UNIQUE INDEX "regularizacion_una_activa_uq" ON "regularizacion_solicitud" ("sourceId") WHERE "status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADA','APLICADA','EN_CORRECCION','EN_CONCILIACION');

CREATE FUNCTION regularizacion_transicion_guard() RETURNS trigger AS $$
DECLARE ok BOOLEAN;
BEGIN
  IF NEW."status" = OLD."status" THEN
    IF OLD."status" IN ('CONCILIADA','RECHAZADA','ANULADA') THEN RAISE EXCEPTION 'PAYROLL_GUARD: una regularización terminada no se modifica'; END IF;
    IF OLD."appliedAt" IS NOT NULL AND (NEW."proposed" IS DISTINCT FROM OLD."proposed" OR NEW."before" IS DISTINCT FROM OLD."before" OR NEW."periodFrom" IS DISTINCT FROM OLD."periodFrom" OR NEW."periodTo" IS DISTINCT FROM OLD."periodTo" OR NEW."simulation" IS DISTINCT FROM OLD."simulation") THEN
      RAISE EXCEPTION 'PAYROLL_GUARD: una regularización aplicada no cambia sus valores';
    END IF;
    RETURN NEW;
  END IF;
  ok := (OLD."status", NEW."status") IN (
    ('BORRADOR','PENDIENTE_N1'), ('BORRADOR','ANULADA'),
    ('PENDIENTE_N1','PENDIENTE_N2'), ('PENDIENTE_N1','RECHAZADA'), ('PENDIENTE_N1','ANULADA'),
    ('PENDIENTE_N2','APROBADA'), ('PENDIENTE_N2','RECHAZADA'), ('PENDIENTE_N2','ANULADA'),
    ('APROBADA','APLICADA'), ('APROBADA','ANULADA'),
    ('APLICADA','EN_CORRECCION'), ('APLICADA','EN_CONCILIACION'), ('EN_CORRECCION','EN_CONCILIACION'), ('EN_CORRECCION','CONCILIADA'), ('EN_CONCILIACION','CONCILIADA'));
  IF NOT ok THEN RAISE EXCEPTION 'PAYROLL_GUARD: transición no permitida de % a %', OLD."status", NEW."status"; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER regularizacion_transicion BEFORE UPDATE ON "regularizacion_solicitud" FOR EACH ROW EXECUTE FUNCTION regularizacion_transicion_guard();
CREATE TRIGGER regularizacion_sin_borrado BEFORE DELETE ON "regularizacion_solicitud" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- 6) Aprobaciones: inmutables, una por nivel, dos personas distintas y distintas de quien solicitó.
CREATE TABLE "regularizacion_aprobacion" (
  "id"          TEXT PRIMARY KEY,
  "solicitudId" TEXT NOT NULL REFERENCES "regularizacion_solicitud"("id") ON DELETE RESTRICT,
  "level"       INTEGER NOT NULL CHECK ("level" IN (1, 2)),
  "decision"    VARCHAR(12) NOT NULL CHECK ("decision" IN ('APROBADA', 'RECHAZADA')),
  "comment"     VARCHAR(500),
  "userId"      TEXT NOT NULL,
  "userEmail"   VARCHAR(150) NOT NULL,
  "decidedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regularizacion_aprobacion_nivel_uq" UNIQUE ("solicitudId", "level"),
  CONSTRAINT "regularizacion_aprobacion_usuario_uq" UNIQUE ("solicitudId", "userId")
);
CREATE TRIGGER regularizacion_aprobacion_inmutable BEFORE UPDATE OR DELETE ON "regularizacion_aprobacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE FUNCTION regularizacion_aprobacion_guard() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "regularizacion_solicitud" s WHERE s."id" = NEW."solicitudId" AND s."requestedByUserId" = NEW."userId") THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: quien solicita una regularización no puede aprobarla';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER regularizacion_aprobacion_sod BEFORE INSERT ON "regularizacion_aprobacion" FOR EACH ROW EXECUTE FUNCTION regularizacion_aprobacion_guard();

-- 7) Nómina de corrección asociada: una por nómina regular afectada.
CREATE TABLE "regularizacion_correccion" (
  "id"                  TEXT PRIMARY KEY,
  "solicitudId"         TEXT NOT NULL REFERENCES "regularizacion_solicitud"("id") ON DELETE RESTRICT,
  "regularProcessId"    TEXT NOT NULL REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "correctionProcessId" TEXT NOT NULL REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "period"              VARCHAR(7) NOT NULL,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "regularizacion_correccion_uq" UNIQUE ("solicitudId", "regularProcessId")
);
CREATE TRIGGER regularizacion_correccion_inmutable BEFORE UPDATE OR DELETE ON "regularizacion_correccion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- 8) Conciliación: la diferencia de remuneración y lo efectivamente pendiente, en columnas separadas. Cada corte queda fijo.
CREATE TABLE "regularizacion_conciliacion" (
  "id"                     TEXT PRIMARY KEY,
  "solicitudId"            TEXT NOT NULL REFERENCES "regularizacion_solicitud"("id") ON DELETE RESTRICT,
  "correctionProcessId"    TEXT NOT NULL,
  "period"                 VARCHAR(7) NOT NULL,
  "diferenciaRemuneracion" DECIMAL(18,2) NOT NULL,
  "pagado"                 DECIMAL(18,2) NOT NULL,
  "enProceso"              DECIMAL(18,2) NOT NULL,
  "pendientePago"          DECIMAL(18,2) NOT NULL,
  "pendienteRecuperacion"  DECIMAL(18,2) NOT NULL,
  "excedente"              DECIMAL(18,2) NOT NULL,
  "performedBy"            VARCHAR(150) NOT NULL,
  "performedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "regularizacion_conciliacion_idx" ON "regularizacion_conciliacion" ("solicitudId", "performedAt");
CREATE TRIGGER regularizacion_conciliacion_inmutable BEFORE UPDATE OR DELETE ON "regularizacion_conciliacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- 9) Control de impacto en declaraciones y documentos emitidos.
CREATE TABLE "regularizacion_impacto" (
  "id"          TEXT PRIMARY KEY,
  "solicitudId" TEXT NOT NULL REFERENCES "regularizacion_solicitud"("id") ON DELETE RESTRICT,
  "period"      VARCHAR(7) NOT NULL,
  "kind"        VARCHAR(30) NOT NULL CHECK ("kind" IN ('DECLARACION_PREVISIONAL','DECLARACION_TRIBUTARIA','INSTITUCION_APV','DOCUMENTO_EMITIDO')),
  "reference"   VARCHAR(200) NOT NULL,
  "status"      VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("status" IN ('PENDIENTE','ATENDIDO','NO_APLICA')),
  "note"        VARCHAR(500),
  "resolvedBy"  VARCHAR(150),
  "resolvedAt"  TIMESTAMP(3),
  CONSTRAINT "regularizacion_impacto_uq" UNIQUE ("solicitudId", "period", "kind", "reference")
);
