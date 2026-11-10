-- ARQ-PORTAL-02 · E-5: cola persistente de correo del Portal con reintentos seguros.
-- Migración ADITIVA: una tabla nueva, dos columnas nulas en col_correo y la ampliación de los estados
-- Horas en UTC (como las escribe y lee Prisma en columnas TIMESTAMP sin zona), no en la zona del servidor.
-- admitidos en col_notificacion."emailStatus". No modifica Nómina ni datos existentes.

CREATE TABLE "col_correo_cola" (
  "id"             TEXT PRIMARY KEY,
  -- Una notificación genera a lo sumo UN correo (deduplicación): 'notif:<id de col_notificacion>'.
  "dedupeKey"      VARCHAR(120) NOT NULL UNIQUE,
  "notificationId" TEXT REFERENCES "col_notificacion"("id") ON DELETE RESTRICT,
  "userId"         TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "toAddress"      VARCHAR(255) NOT NULL,
  "subject"        VARCHAR(200) NOT NULL,
  -- Texto genérico (sin montos, documentos ni enlaces de un solo uso): ver mail-queue-rules.ts.
  "body"           VARCHAR(2000) NOT NULL,
  "purpose"        VARCHAR(40) NOT NULL,
  "status"         VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE' CHECK ("status" IN ('PENDIENTE', 'ENVIANDO', 'ENVIADO', 'FALLIDO', 'DESCARTADO')),
  "attempts"       INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "maxAttempts"    INTEGER NOT NULL DEFAULT 6 CHECK ("maxAttempts" BETWEEN 1 AND 20),
  "nextAttemptAt"  TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "lockedUntil"    TIMESTAMP(3),
  "lockedBy"       VARCHAR(80),
  "lastError"      VARCHAR(300),
  "sentAt"         TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT "col_correo_cola_enviado" CHECK (("status" = 'ENVIADO') = ("sentAt" IS NOT NULL)),
  CONSTRAINT "col_correo_cola_intentos" CHECK ("attempts" <= "maxAttempts"),
  CONSTRAINT "col_correo_cola_lease" CHECK (("status" = 'ENVIANDO') = ("lockedUntil" IS NOT NULL AND "lockedBy" IS NOT NULL))
);
CREATE INDEX "col_correo_cola_pendientes_idx" ON "col_correo_cola" ("status", "nextAttemptAt");

-- Candados: la cola no se borra; el contenido no cambia; un correo terminado no se reabre; los
-- intentos no retroceden. (Las transiciones válidas las ejecuta PortalMailQueueService.)
CREATE FUNCTION col_correo_cola_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'COL_CORREO_COLA: la cola de correo no se elimina (trazabilidad)'; END IF;
  IF NEW."dedupeKey" IS DISTINCT FROM OLD."dedupeKey" OR NEW."toAddress" IS DISTINCT FROM OLD."toAddress" OR NEW."subject" IS DISTINCT FROM OLD."subject"
     OR NEW."body" IS DISTINCT FROM OLD."body" OR NEW."purpose" IS DISTINCT FROM OLD."purpose" OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."notificationId" IS DISTINCT FROM OLD."notificationId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'COL_CORREO_COLA: el contenido de un correo encolado no se modifica';
  END IF;
  IF OLD."status" IN ('ENVIADO', 'FALLIDO', 'DESCARTADO') THEN RAISE EXCEPTION 'COL_CORREO_COLA: un correo terminado (%) no se reabre', OLD."status"; END IF;
  IF NEW."attempts" < OLD."attempts" THEN RAISE EXCEPTION 'COL_CORREO_COLA: los intentos no retroceden'; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER col_correo_cola_guard BEFORE UPDATE OR DELETE ON "col_correo_cola" FOR EACH ROW EXECUTE FUNCTION col_correo_cola_guard();

-- Cada intento queda en el registro inmutable col_correo, vinculado a su fila de la cola.
ALTER TABLE "col_correo" ADD COLUMN "queueId" TEXT REFERENCES "col_correo_cola"("id") ON DELETE RESTRICT;
ALTER TABLE "col_correo" ADD COLUMN "attempt" INTEGER CHECK ("attempt" IS NULL OR "attempt" >= 1);
CREATE INDEX "col_correo_queue_idx" ON "col_correo" ("queueId");

-- Estados del correo de cada notificación: se agregan PENDIENTE, REINTENTO y FALLIDO.
DO $$ DECLARE c record; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = '"col_notificacion"'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%emailStatus%' LOOP
    EXECUTE format('ALTER TABLE "col_notificacion" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE "col_notificacion" ADD CONSTRAINT "col_notificacion_emailStatus_check"
  CHECK ("emailStatus" IN ('NO_APLICA', 'PENDIENTE', 'REINTENTO', 'ENVIADO', 'SIN_CANAL', 'ERROR', 'FALLIDO'));
