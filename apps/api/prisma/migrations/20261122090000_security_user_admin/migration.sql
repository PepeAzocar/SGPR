-- SEG-USR: administración de usuarios (creación, modificación, activación/desactivación) con auditoría.
-- Migración aditiva: columnas NULLABLE en "User" (las cuentas existentes no cambian), tabla nueva de
-- auditoría append-only y dos salvaguardas de integridad.

-- CreateEnum
CREATE TYPE "UserType" AS ENUM ('COLABORADOR', 'OPERADOR');

-- AlterTable (sin valores por defecto: ninguna fila existente se modifica)
ALTER TABLE "User"
  ADD COLUMN "fullName" VARCHAR(150),
  ADD COLUMN "userType" "UserType",
  ADD COLUMN "createdBy" VARCHAR(150),
  ADD COLUMN "updatedBy" VARCHAR(150),
  ADD COLUMN "deactivatedAt" TIMESTAMP(3),
  ADD COLUMN "deactivatedBy" VARCHAR(150);

-- Sin duplicados por mayúsculas/minúsculas en el identificador de acceso.
CREATE UNIQUE INDEX "User_email_lower_key" ON "User" (LOWER("email"));

-- CreateTable
CREATE TABLE "SecurityAuditLog" (
    "id" TEXT NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "targetUserId" TEXT,
    "targetEmail" VARCHAR(255),
    "performedById" TEXT,
    "performedBy" VARCHAR(255) NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityAuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SecurityAuditLog_targetUserId_createdAt_idx" ON "SecurityAuditLog"("targetUserId", "createdAt");
CREATE INDEX "SecurityAuditLog_action_createdAt_idx" ON "SecurityAuditLog"("action", "createdAt");

-- La auditoría de seguridad es append-only.
CREATE OR REPLACE FUNCTION seg_auditoria_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'SEG_AUDITORIA_INMUTABLE: "SecurityAuditLog" no admite % (registro append-only)', TG_OP USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER seg_auditoria_inmutable BEFORE UPDATE OR DELETE ON "SecurityAuditLog" FOR EACH ROW EXECUTE FUNCTION seg_auditoria_inmutable();

-- El identificador de acceso no cambia: solicitudes, aprobaciones y auditorías lo registran por correo
-- (segregación solicitante ≠ aprobador de firma electrónica), por lo que cambiarlo rompería el historial.
CREATE OR REPLACE FUNCTION seg_usuario_email_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."email" IS DISTINCT FROM OLD."email" THEN
    RAISE EXCEPTION 'SEG_IDENTIFICADOR_INMUTABLE: el identificador de acceso de un usuario no se modifica' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER seg_usuario_email_inmutable BEFORE UPDATE OF "email" ON "User" FOR EACH ROW EXECUTE FUNCTION seg_usuario_email_inmutable();
