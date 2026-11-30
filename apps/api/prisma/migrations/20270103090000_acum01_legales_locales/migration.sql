-- ACUM-01 (2026-11-30): acumuladores LEGALES primarios (cuatro cuadrantes) y acumuladores LOCALES por empresa.
-- Migración ADITIVA: agrega columnas, una tabla de auditoría, restricciones y triggers de protección, y siembra
-- los cuatro acumuladores legales y el permiso de aprobación. No modifica liquidaciones, resultados
-- (PayrollResultAccumulator) ni los acumuladores existentes (solo documenta la etapa de sus versiones).
-- Reversión: REVERTIR_ACUM01.sql (docs/acumuladores). Transacción única: todo o nada.
BEGIN;

-- 1. Ficha del acumulador: finalidad, empresa, régimen, grupo objetivo y origen de la copia ─────────────────
ALTER TABLE "PayrollAccumulator" ADD COLUMN "copiedFromId" TEXT,
ADD COLUMN "laborRegimeId" TEXT,
ADD COLUMN "legalEntityId" TEXT,
ADD COLUMN "purpose" VARCHAR(300),
ADD COLUMN "targetGroupId" TEXT;

ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_targetGroupId_fkey" FOREIGN KEY ("targetGroupId") REFERENCES "PayrollTargetGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Código único dentro de su ámbito: global para los comunes; por empresa para los locales.
DROP INDEX "PayrollAccumulator_code_key";
CREATE UNIQUE INDEX "PayrollAccumulator_code_common_key" ON "PayrollAccumulator" ("code") WHERE "legalEntityId" IS NULL;
CREATE UNIQUE INDEX "PayrollAccumulator_entity_code_key" ON "PayrollAccumulator" ("legalEntityId", "code") WHERE "legalEntityId" IS NOT NULL;
CREATE INDEX "PayrollAccumulator_legalEntityId_code_idx" ON "PayrollAccumulator"("legalEntityId", "code");

-- Clasificación y prefijo reservado LOC_ (solo locales, y todo local con empresa).
ALTER TABLE "PayrollAccumulator" DROP CONSTRAINT IF EXISTS "PayrollAccumulator_kind_check";
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_kind_check" CHECK ("kind" IN ('LEGAL', 'SISTEMA', 'CONFIGURABLE', 'LOCAL'));
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_local_scope_check" CHECK (("kind" = 'LOCAL') = ("legalEntityId" IS NOT NULL));
ALTER TABLE "PayrollAccumulator" ADD CONSTRAINT "PayrollAccumulator_local_prefix_check" CHECK (("kind" = 'LOCAL') = ("code" LIKE 'LOC\_%'));

-- 2. Versión: etapa de resolución y circuito de validación ───────────────────────────────────────────────
ALTER TABLE "PayrollAccumulatorVersion" ADD COLUMN "approvedAt" TIMESTAMP(3),
ADD COLUMN "approvedBy" VARCHAR(150),
ADD COLUMN "inactivatedAt" TIMESTAMP(3),
ADD COLUMN "inactivatedBy" VARCHAR(150),
ADD COLUMN "inactivationReason" VARCHAR(500),
ADD COLUMN "rejectedAt" TIMESTAMP(3),
ADD COLUMN "rejectedBy" VARCHAR(150),
ADD COLUMN "rejectionReason" VARCHAR(500),
ADD COLUMN "stage" VARCHAR(10) NOT NULL DEFAULT 'POST',
ADD COLUMN "submittedAt" TIMESTAMP(3),
ADD COLUMN "submittedBy" VARCHAR(150);
ALTER TABLE "PayrollAccumulatorVersion" ADD CONSTRAINT "PayrollAccumulatorVersion_stage_check" CHECK ("stage" IN ('PRE', 'POST', 'FINAL'));
-- Selector CUADRANTE (clasificación legal primaria) además de CONCEPTO, MARCA, TIPO y ACUMULADOR.
ALTER TABLE "PayrollAccumulatorMember" DROP CONSTRAINT IF EXISTS "PayrollAccumulatorMember_selector_check";
ALTER TABLE "PayrollAccumulatorMember" ADD CONSTRAINT "PayrollAccumulatorMember_selector_check" CHECK ("selector" IN ('CONCEPTO', 'MARCA', 'TIPO', 'CUADRANTE', 'ACUMULADOR'));

-- Etapa documental de las versiones existentes (el cálculo de los SISTEMA sigue saliendo de su fuente):
-- los totales de CT-09 y el costo del empleador solo existen al final.
UPDATE "PayrollAccumulatorVersion" v SET "stage" = 'FINAL' FROM "PayrollAccumulator" a
WHERE a.id = v."accumulatorId" AND a.kind = 'SISTEMA' AND (a.source LIKE 'TOTAL:%' OR a.source IN ('COSTO_TOTAL', 'COSTO_EMPLEADOR'));

-- 3. Auditoría inmutable ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "PayrollAccumulatorAudit" (
    "id" TEXT NOT NULL,
    "accumulatorId" TEXT NOT NULL,
    "versionId" TEXT,
    "action" VARCHAR(30) NOT NULL,
    "performedBy" VARCHAR(150),
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayrollAccumulatorAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PayrollAccumulatorAudit_accumulatorId_createdAt_idx" ON "PayrollAccumulatorAudit"("accumulatorId", "createdAt");
ALTER TABLE "PayrollAccumulatorAudit" ADD CONSTRAINT "PayrollAccumulatorAudit_accumulatorId_fkey" FOREIGN KEY ("accumulatorId") REFERENCES "PayrollAccumulator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION gpr_acum_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ACUM_AUDIT_GUARD: la auditoría de acumuladores es inmutable (no admite % )', TG_OP;
END $$;
CREATE TRIGGER "PayrollAccumulatorAudit_immutable" BEFORE UPDATE OR DELETE ON "PayrollAccumulatorAudit"
FOR EACH ROW EXECUTE FUNCTION gpr_acum_audit_immutable();

-- 4. Protección de versiones (historización): solo un BORRADOR admite cambios de composición ──────────────
CREATE OR REPLACE FUNCTION gpr_acum_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  SELECT status::text INTO st FROM "PayrollAccumulatorVersion" WHERE id = COALESCE(NEW."versionId", OLD."versionId");
  -- Versión inexistente: borrado en cascada de un borrador (la versión ya fue validada por su propio trigger).
  IF st IS NOT NULL AND st <> 'DRAFT' THEN
    RAISE EXCEPTION 'ACUM_VERSION_GUARD: la composición de una versión % no se modifica; cree una versión nueva', st;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER "PayrollAccumulatorMember_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PayrollAccumulatorMember"
FOR EACH ROW EXECUTE FUNCTION gpr_acum_member_guard();

CREATE OR REPLACE FUNCTION gpr_acum_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status::text <> 'DRAFT' OR OLD."activatedAt" IS NOT NULL OR EXISTS (SELECT 1 FROM "PayrollResultAccumulator" r WHERE r."accumulatorVersionId" = OLD.id) THEN
      RAISE EXCEPTION 'ACUM_VERSION_GUARD: una versión % (o usada en una liquidación) no se elimina', OLD.status;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status::text <> 'DRAFT' THEN
    IF NEW."effectiveFrom" <> OLD."effectiveFrom" OR NEW.rounding <> OLD.rounding OR NEW.stage <> OLD.stage OR NEW."accumulatorId" <> OLD."accumulatorId" OR NEW.version <> OLD.version THEN
      RAISE EXCEPTION 'ACUM_VERSION_GUARD: la vigencia desde, el redondeo y la etapa de una versión % no se modifican', OLD.status;
    END IF;
    IF OLD.status::text IN ('INACTIVE', 'REJECTED') AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'ACUM_VERSION_GUARD: una versión % es definitiva', OLD.status;
    END IF;
    -- La vigencia de una versión activa o histórica solo se acorta (nunca se extiende ni se reabre).
    IF OLD.status::text IN ('ACTIVE', 'INACTIVE') AND OLD."effectiveTo" IS NOT NULL AND (NEW."effectiveTo" IS NULL OR NEW."effectiveTo" > OLD."effectiveTo") THEN
      RAISE EXCEPTION 'ACUM_VERSION_GUARD: la vigencia de una versión histórica no se extiende';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayrollAccumulatorVersion_guard" BEFORE UPDATE OR DELETE ON "PayrollAccumulatorVersion"
FOR EACH ROW EXECUTE FUNCTION gpr_acum_version_guard();

-- 5. Protección del acumulador: sin eliminación física; código, clase y empresa inmutables; legales y del
--    sistema protegidos ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION gpr_acum_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACUM_GUARD: los acumuladores no se eliminan físicamente (%); se inactivan con fecha efectiva', OLD.code;
  END IF;
  IF NEW.code <> OLD.code OR NEW.kind <> OLD.kind OR NEW."legalEntityId" IS DISTINCT FROM OLD."legalEntityId" THEN
    RAISE EXCEPTION 'ACUM_GUARD: el código, la clase y la empresa de un acumulador no se modifican (%): las fórmulas y liquidaciones lo referencian', OLD.code;
  END IF;
  IF OLD.kind IN ('LEGAL', 'SISTEMA') AND (NEW.source IS DISTINCT FROM OLD.source OR NEW."isActive" <> OLD."isActive" OR NEW."laborRegimeId" IS DISTINCT FROM OLD."laborRegimeId") THEN
    RAISE EXCEPTION 'ACUM_GUARD: un acumulador % es protegido (%)', OLD.kind, OLD.code;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayrollAccumulator_guard" BEFORE UPDATE OR DELETE ON "PayrollAccumulator"
FOR EACH ROW EXECUTE FUNCTION gpr_acum_guard();

-- 6. Siembra: cuatro acumuladores LEGALES primarios (clasificación legal de haberes) ──────────────────────
-- Cada línea de haber del trabajador cae en exactamente un cuadrante según sus propias marcas (imponible =
-- afecta a cotización previsional; tributable = afecta al impuesto único). Los tres primeros están completos
-- tras la etapa PRE (la etapa POST no admite haberes imponibles ni tributables): se leen desde POST. El cuarto
-- puede recibir haberes de la etapa POST: solo existe al final.
INSERT INTO "PayrollAccumulator" (id, code, name, description, kind, category, source, "isSystem", "isActive", purpose, "createdBy", "createdAt", "updatedAt") VALUES
('acum_leg_imp_trib', 'HAB_IMP_TRIB', 'Haberes imponibles y tributables', 'Cuadrante legal 1: haberes afectos a cotización previsional y a impuesto único', 'LEGAL', 'HABERES', NULL, TRUE, TRUE, 'Clasificación legal primaria de haberes', 'migracion:ACUM-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('acum_leg_imp_no_trib', 'HAB_IMP_NO_TRIB', 'Haberes imponibles y no tributables', 'Cuadrante legal 2: haberes afectos a cotización previsional y no afectos a impuesto único', 'LEGAL', 'HABERES', NULL, TRUE, TRUE, 'Clasificación legal primaria de haberes', 'migracion:ACUM-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('acum_leg_no_imp_trib', 'HAB_NO_IMP_TRIB', 'Haberes no imponibles y tributables', 'Cuadrante legal 3: haberes no afectos a cotización previsional y afectos a impuesto único', 'LEGAL', 'HABERES', NULL, TRUE, TRUE, 'Clasificación legal primaria de haberes', 'migracion:ACUM-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('acum_leg_no_imp_no_trib', 'HAB_NO_IMP_NO_TRIB', 'Haberes no imponibles y no tributables', 'Cuadrante legal 4: haberes no afectos a cotización previsional ni a impuesto único', 'LEGAL', 'HABERES', NULL, TRUE, TRUE, 'Clasificación legal primaria de haberes', 'migracion:ACUM-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- La versión nace en borrador (el trigger de miembros lo exige), recibe su miembro y se activa.
INSERT INTO "PayrollAccumulatorVersion" (id, "accumulatorId", version, "effectiveFrom", status, rounding, stage, notes, "createdBy", "createdAt") VALUES
('acumv_leg_imp_trib', 'acum_leg_imp_trib', 1, '2000-01-01', 'DRAFT', 'NINGUNO', 'POST', 'ACUM-01: cuadrante IMP_TRIB', 'migracion:ACUM-01', CURRENT_TIMESTAMP),
('acumv_leg_imp_no_trib', 'acum_leg_imp_no_trib', 1, '2000-01-01', 'DRAFT', 'NINGUNO', 'POST', 'ACUM-01: cuadrante IMP_NO_TRIB', 'migracion:ACUM-01', CURRENT_TIMESTAMP),
('acumv_leg_no_imp_trib', 'acum_leg_no_imp_trib', 1, '2000-01-01', 'DRAFT', 'NINGUNO', 'POST', 'ACUM-01: cuadrante NO_IMP_TRIB', 'migracion:ACUM-01', CURRENT_TIMESTAMP),
('acumv_leg_no_imp_no_trib', 'acum_leg_no_imp_no_trib', 1, '2000-01-01', 'DRAFT', 'NINGUNO', 'FINAL', 'ACUM-01: cuadrante NO_IMP_NO_TRIB (recibe haberes de la etapa POST)', 'migracion:ACUM-01', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
INSERT INTO "PayrollAccumulatorMember" (id, "versionId", selector, value, include, sign, factor, notes) VALUES
('acumm_leg_imp_trib', 'acumv_leg_imp_trib', 'CUADRANTE', 'IMP_TRIB', TRUE, 1, 1, 'Clasificación legal primaria'),
('acumm_leg_imp_no_trib', 'acumv_leg_imp_no_trib', 'CUADRANTE', 'IMP_NO_TRIB', TRUE, 1, 1, 'Clasificación legal primaria'),
('acumm_leg_no_imp_trib', 'acumv_leg_no_imp_trib', 'CUADRANTE', 'NO_IMP_TRIB', TRUE, 1, 1, 'Clasificación legal primaria'),
('acumm_leg_no_imp_no_trib', 'acumv_leg_no_imp_no_trib', 'CUADRANTE', 'NO_IMP_NO_TRIB', TRUE, 1, 1, 'Clasificación legal primaria')
ON CONFLICT DO NOTHING;
UPDATE "PayrollAccumulatorVersion" SET status = 'ACTIVE', "activatedBy" = 'migracion:ACUM-01', "activatedAt" = CURRENT_TIMESTAMP
WHERE id IN ('acumv_leg_imp_trib', 'acumv_leg_imp_no_trib', 'acumv_leg_no_imp_trib', 'acumv_leg_no_imp_no_trib') AND status = 'DRAFT';
INSERT INTO "PayrollAccumulatorAudit" (id, "accumulatorId", "versionId", action, "performedBy", detail) VALUES
('acuma_leg_imp_trib', 'acum_leg_imp_trib', 'acumv_leg_imp_trib', 'CREAR', 'migracion:ACUM-01', '{"origen":"siembra de los acumuladores legales primarios"}'),
('acuma_leg_imp_no_trib', 'acum_leg_imp_no_trib', 'acumv_leg_imp_no_trib', 'CREAR', 'migracion:ACUM-01', '{"origen":"siembra de los acumuladores legales primarios"}'),
('acuma_leg_no_imp_trib', 'acum_leg_no_imp_trib', 'acumv_leg_no_imp_trib', 'CREAR', 'migracion:ACUM-01', '{"origen":"siembra de los acumuladores legales primarios"}'),
('acuma_leg_no_imp_no_trib', 'acum_leg_no_imp_no_trib', 'acumv_leg_no_imp_no_trib', 'CREAR', 'migracion:ACUM-01', '{"origen":"siembra de los acumuladores legales primarios"}')
ON CONFLICT DO NOTHING;

-- 7. Permiso de aprobación (control: asignación explícita, sin atajo del rol ADMIN legado) y rol ─────────
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_acum_approve', 'payroll.accumulators.approve', 'Aprobar versiones de acumuladores locales', 'PAYROLL', 'Aprobar o rechazar una versión de acumulador enviada a validación por otra persona (segregación de funciones)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_acum_approver', 'PAYROLL_ACCUMULATOR_APPROVER', 'Aprobador de acumuladores de nómina', 'Valida y aprueba las versiones de acumuladores locales preparadas por otra persona', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM (VALUES ('PAYROLL_ACCUMULATOR_APPROVER', 'payroll.view'), ('PAYROLL_ACCUMULATOR_APPROVER', 'payroll.accumulators.approve')) v(role, perm)
JOIN "AccessRole" r ON r.code = v.role JOIN "AccessPermission" p ON p.code = v.perm
ON CONFLICT DO NOTHING;

COMMIT;
