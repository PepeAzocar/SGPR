-- GPR · Procedimiento de recuperación de la migración 20261214090000_portal02_cola_correo (ARQ-PORTAL-02 · E-5).
-- Validado sobre una restauración aislada de la base oficial (10-11-2026): deja el esquema idéntico al previo.
--
-- Úsese SOLO si la migración presenta una inconsistencia y ANTES de que la cola tenga uso real:
--  - se detiene si la cola tiene correos o si alguna notificación usa los estados nuevos
--    (en ese caso la recuperación es restaurar el respaldo previo completo, no este script);
--  - no borra registros de negocio: elimina solo los objetos que creó la migración y su registro en _prisma_migrations.
-- Ejecutar con la API detenida:  psql -d gpr -v ON_ERROR_STOP=1 -f revertir_20261214090000_portal02_cola_correo.sql

BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "col_correo_cola") THEN RAISE EXCEPTION 'La cola tiene correos: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "col_correo" WHERE "queueId" IS NOT NULL OR "attempt" IS NOT NULL) THEN RAISE EXCEPTION 'col_correo ya registra intentos de la cola: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "col_notificacion" WHERE "emailStatus" NOT IN ('NO_APLICA', 'ENVIADO', 'SIN_CANAL', 'ERROR')) THEN RAISE EXCEPTION 'Hay notificaciones con estados nuevos: use el respaldo previo completo'; END IF;
END $$;

ALTER TABLE "col_notificacion" DROP CONSTRAINT "col_notificacion_emailStatus_check";
ALTER TABLE "col_notificacion" ADD CONSTRAINT "col_notificacion_emailStatus_check"
  -- Misma expresión que generó la definición original de la columna (VARCHAR), para un esquema textualmente idéntico.
  CHECK ((("emailStatus")::text = ANY (ARRAY[('NO_APLICA'::character varying)::text, ('ENVIADO'::character varying)::text, ('SIN_CANAL'::character varying)::text, ('ERROR'::character varying)::text])));

DROP INDEX "col_correo_queue_idx";
ALTER TABLE "col_correo" DROP COLUMN "attempt";
ALTER TABLE "col_correo" DROP COLUMN "queueId";

DROP TABLE "col_correo_cola";
DROP FUNCTION col_correo_cola_guard();

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261214090000_portal02_cola_correo';
COMMIT;
