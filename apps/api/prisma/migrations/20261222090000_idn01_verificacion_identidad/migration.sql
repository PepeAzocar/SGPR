-- IDN-01 (cierre) — Verificación de identidades administrativas. Migración ADITIVA: no modifica ningún RUN,
-- rol, permiso ni contraseña. Solo clasifica el nivel de los RUN existentes como VALIDADO (formato y dígito
-- verificador comprobados al ingresarlos), que NO es prueba de identidad.
--
-- Niveles:
--   DECLARADO  : RUN informado por la persona y aún sin efecto (solicitud pendiente en seg_identidad_solicitud).
--   VALIDADO   : RUN con formato y dígito verificador correctos y sin coincidencias con otras personas: rige para la
--                segregación de funciones, pero NO acredita identidad.
--   VERIFICADO : identidad comprobada contra documento por un administrador autorizado distinto (o, una sola vez,
--                por el procedimiento local excepcional del administrador inicial), con evidencia y auditoría.

ALTER TABLE "User" ADD COLUMN "identityLevel" VARCHAR(12);
ALTER TABLE "User" ADD COLUMN "identityVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "identityVerifiedBy" VARCHAR(255);
ALTER TABLE "User" ADD COLUMN "identityVerifiedById" TEXT;
ALTER TABLE "User" ADD COLUMN "identityVerifiedVia" VARCHAR(30);
ALTER TABLE "User" ADD CONSTRAINT "User_identityLevel_chk" CHECK (
  ("identityLevel" IS NULL AND "personRut" IS NULL) OR
  ("identityLevel" = 'VALIDADO' AND "personRut" IS NOT NULL) OR
  ("identityLevel" = 'VERIFICADO' AND "personRut" IS NOT NULL AND "identityVerifiedAt" IS NOT NULL AND "identityVerifiedBy" IS NOT NULL AND "identityVerifiedVia" IS NOT NULL)
) NOT VALID;

-- Clasificación (no es un cambio de identidad): los RUN existentes quedan VALIDADOS, no verificados.
UPDATE "User" SET "identityLevel" = 'VALIDADO' WHERE "personRut" IS NOT NULL AND "identityLevel" IS NULL;
ALTER TABLE "User" VALIDATE CONSTRAINT "User_identityLevel_chk";

-- Solicitudes de identidad: declaración con coincidencias (DECLARADO) y corrección de RUN (autorización independiente).
CREATE TABLE "seg_identidad_solicitud" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "tipo" VARCHAR(20) NOT NULL CHECK ("tipo" IN ('DECLARACION', 'CORRECCION')),
  "rutAnterior" VARCHAR(12),
  "rutPropuesto" VARCHAR(12) NOT NULL CHECK ("rutPropuesto" ~ '^[1-9][0-9]{0,8}-[0-9K]$'),
  "motivo" TEXT NOT NULL,
  "evidencia" TEXT,
  "coincidencias" JSONB,
  "estado" VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("estado" IN ('PENDIENTE', 'APROBADA', 'RECHAZADA')),
  "solicitadoPor" VARCHAR(255) NOT NULL,
  "solicitadoPorId" TEXT,
  "solicitadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resueltoPor" VARCHAR(255),
  "resueltoPorId" TEXT,
  "resueltoEn" TIMESTAMP(3),
  "resolucion" TEXT,
  "evidenciaVerificacion" TEXT,
  CONSTRAINT "seg_identidad_solicitud_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "seg_identidad_solicitud_pendiente_uq" ON "seg_identidad_solicitud" ("userId") WHERE "estado" = 'PENDIENTE';
CREATE INDEX "seg_identidad_solicitud_estado_idx" ON "seg_identidad_solicitud" ("estado", "solicitadoEn");

-- Inalterable: no se elimina; solo se resuelve UNA vez (PENDIENTE → APROBADA/RECHAZADA) y sin tocar lo solicitado.
CREATE OR REPLACE FUNCTION seg_identidad_solicitud_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SEG_IDENTIDAD: las solicitudes de identidad no se eliminan' USING ERRCODE = 'P0001'; END IF;
  IF OLD."estado" <> 'PENDIENTE' THEN RAISE EXCEPTION 'SEG_IDENTIDAD: la solicitud ya fue resuelta y es inalterable' USING ERRCODE = 'P0001'; END IF;
  IF NEW."estado" = 'PENDIENTE' OR NEW."resueltoPor" IS NULL OR NEW."resueltoEn" IS NULL THEN
    RAISE EXCEPTION 'SEG_IDENTIDAD: una solicitud solo se modifica para resolverla' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW."userId", NEW."tipo", NEW."rutAnterior", NEW."rutPropuesto", NEW."motivo", NEW."evidencia", NEW."coincidencias", NEW."solicitadoPor", NEW."solicitadoPorId", NEW."solicitadoEn")
     IS DISTINCT FROM (OLD."userId", OLD."tipo", OLD."rutAnterior", OLD."rutPropuesto", OLD."motivo", OLD."evidencia", OLD."coincidencias", OLD."solicitadoPor", OLD."solicitadoPorId", OLD."solicitadoEn") THEN
    RAISE EXCEPTION 'SEG_IDENTIDAD: los datos solicitados no se modifican' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seg_identidad_solicitud_guard" BEFORE UPDATE OR DELETE ON "seg_identidad_solicitud"
  FOR EACH ROW EXECUTE FUNCTION seg_identidad_solicitud_guard();

-- El RUN sigue siendo inmutable, salvo una CORRECCIÓN aprobada por un administrador independiente (la aplicación
-- informa la solicitud en gpr.identity_correction dentro de la misma transacción).
CREATE OR REPLACE FUNCTION seg_usuario_identidad_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE emp_rut text; corr text;
BEGIN
  IF NEW."employeeId" IS NOT NULL THEN
    SELECT upper(replace("rut", '.', '')) INTO emp_rut FROM "Employee" WHERE "id" = NEW."employeeId";
    IF NEW."personRut" IS NULL AND emp_rut IS NOT NULL THEN
      NEW."personRut" := emp_rut;
    END IF;
    IF emp_rut IS NOT NULL AND NEW."personRut" IS DISTINCT FROM emp_rut THEN
      RAISE EXCEPTION 'SEG_GUARD: el RUN de la cuenta no coincide con el del colaborador vinculado';
    END IF;
  END IF;
  IF NEW."personRut" IS NOT NULL AND NEW."personRut" !~ '^[1-9][0-9]{0,8}-[0-9K]$' THEN
    RAISE EXCEPTION 'SEG_GUARD: RUN de la persona con formato no canónico';
  END IF;
  IF NEW."personRut" IS NOT NULL AND NEW."identityLevel" IS NULL THEN
    NEW."identityLevel" := 'VALIDADO';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."personRut" IS NOT NULL AND NEW."personRut" IS DISTINCT FROM OLD."personRut" THEN
    corr := current_setting('gpr.identity_correction', true);
    IF corr IS NULL OR corr = '' OR NOT EXISTS (
      SELECT 1 FROM "seg_identidad_solicitud" s WHERE s."id" = corr AND s."userId" = NEW."id" AND s."tipo" = 'CORRECCION'
        AND s."estado" = 'APROBADA' AND s."rutAnterior" = OLD."personRut" AND s."rutPropuesto" = NEW."personRut") THEN
      RAISE EXCEPTION 'SEG_GUARD: la identidad (RUN) de una cuenta no se modifica sin una corrección aprobada por un administrador independiente';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Toda variación de identidad queda en la bitácora inalterable, también si se hiciera por SQL directo.
CREATE OR REPLACE FUNCTION seg_usuario_identidad_bitacora() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor text;
BEGIN
  IF NEW."personRut" IS DISTINCT FROM OLD."personRut" OR NEW."identityLevel" IS DISTINCT FROM OLD."identityLevel" THEN
    actor := NULLIF(current_setting('gpr.identity_actor', true), '');
    INSERT INTO "SecurityAuditLog" ("id", "action", "targetUserId", "targetEmail", "performedBy", "detail", "createdAt")
    VALUES (gen_random_uuid()::text, 'IDENTIDAD_CAMBIO_REGISTRADO', NEW."id", NEW."email", COALESCE(actor, 'sql-directo:' || session_user),
      jsonb_build_object('rut', jsonb_build_object('antes', OLD."personRut", 'despues', NEW."personRut"),
                         'nivel', jsonb_build_object('antes', OLD."identityLevel", 'despues', NEW."identityLevel"),
                         'via', NEW."identityVerifiedVia", 'verificadoPor', NEW."identityVerifiedBy", 'origen', CASE WHEN actor IS NULL THEN 'FUERA_DE_LA_APLICACION' ELSE 'APLICACION' END),
      CURRENT_TIMESTAMP);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seg_usuario_identidad_bitacora" AFTER UPDATE ON "User"
  FOR EACH ROW EXECUTE FUNCTION seg_usuario_identidad_bitacora();
