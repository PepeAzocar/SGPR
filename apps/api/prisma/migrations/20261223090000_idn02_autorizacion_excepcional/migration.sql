-- IDN-02 — Autorización excepcional doble. Migración ADITIVA: no modifica usuarios, RUN, roles, permisos ni claves.
-- La cadena de verificación (IDN-01) impide que quien fue verificado por una persona la eleve. Como toda la
-- organización desciende del administrador inicial, ese bloqueo era irreversible para él y para los roles que posee.
-- Este registro permite, SOLO en ese caso, otorgar roles o permisos (nunca de Seguridad ni alcance global) con dos
-- personas independientes: un administrador verificado solicita y OTRO, no vinculado por verificación con el
-- solicitante y ajeno al beneficio, aprueba. Inalterable una vez resuelto.

CREATE TABLE "seg_autorizacion_excepcional" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "tipo" VARCHAR(20) NOT NULL CHECK ("tipo" IN ('ROLES_USUARIO', 'PERMISOS_ROL')),
  "userId" TEXT REFERENCES "User"("id") ON DELETE RESTRICT,
  "roleId" TEXT REFERENCES "AccessRole"("id") ON DELETE RESTRICT,
  "codigos" TEXT[] NOT NULL CHECK (cardinality("codigos") BETWEEN 1 AND 100),
  "motivo" TEXT NOT NULL,
  "estado" VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("estado" IN ('PENDIENTE', 'APROBADA', 'RECHAZADA')),
  "solicitadoPor" VARCHAR(255) NOT NULL,
  "solicitadoPorId" TEXT NOT NULL,
  "solicitadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resueltoPor" VARCHAR(255),
  "resueltoPorId" TEXT,
  "resueltoEn" TIMESTAMP(3),
  "resolucion" TEXT,
  CONSTRAINT "seg_autorizacion_excepcional_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "seg_autorizacion_excepcional_destino_chk" CHECK (
    ("tipo" = 'ROLES_USUARIO' AND "userId" IS NOT NULL AND "roleId" IS NULL) OR
    ("tipo" = 'PERMISOS_ROL' AND "roleId" IS NOT NULL AND "userId" IS NULL))
);
CREATE UNIQUE INDEX "seg_autorizacion_excepcional_usuario_pend_uq" ON "seg_autorizacion_excepcional" ("userId") WHERE "estado" = 'PENDIENTE' AND "userId" IS NOT NULL;
CREATE UNIQUE INDEX "seg_autorizacion_excepcional_rol_pend_uq" ON "seg_autorizacion_excepcional" ("roleId") WHERE "estado" = 'PENDIENTE' AND "roleId" IS NOT NULL;
CREATE INDEX "seg_autorizacion_excepcional_estado_idx" ON "seg_autorizacion_excepcional" ("estado", "solicitadoEn");

CREATE OR REPLACE FUNCTION seg_autorizacion_excepcional_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SEG_AUTORIZACION: las autorizaciones excepcionales no se eliminan' USING ERRCODE = 'P0001'; END IF;
  IF OLD."estado" <> 'PENDIENTE' THEN RAISE EXCEPTION 'SEG_AUTORIZACION: la autorización ya fue resuelta y es inalterable' USING ERRCODE = 'P0001'; END IF;
  IF NEW."estado" = 'PENDIENTE' OR NEW."resueltoPor" IS NULL OR NEW."resueltoPorId" IS NULL OR NEW."resueltoEn" IS NULL THEN
    RAISE EXCEPTION 'SEG_AUTORIZACION: una autorización solo se modifica para resolverla' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."resueltoPorId" = OLD."solicitadoPorId" AND NEW."estado" = 'APROBADA' THEN
    RAISE EXCEPTION 'SEG_AUTORIZACION: quien solicita no aprueba' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW."tipo", NEW."userId", NEW."roleId", NEW."codigos", NEW."motivo", NEW."solicitadoPor", NEW."solicitadoPorId", NEW."solicitadoEn")
     IS DISTINCT FROM (OLD."tipo", OLD."userId", OLD."roleId", OLD."codigos", OLD."motivo", OLD."solicitadoPor", OLD."solicitadoPorId", OLD."solicitadoEn") THEN
    RAISE EXCEPTION 'SEG_AUTORIZACION: los datos solicitados no se modifican' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seg_autorizacion_excepcional_guard" BEFORE UPDATE OR DELETE ON "seg_autorizacion_excepcional"
  FOR EACH ROW EXECUTE FUNCTION seg_autorizacion_excepcional_guard();
