-- DOC-02 — Reversión de la migración 20270110090000_doc02_origen_posiciones (probar primero en una copia).
-- ADVERTENCIA: elimina documentos de origen, declaraciones y firmas internas registradas. Respaldar antes. Las versiones
-- APROBADAS con DOC-02 conservan su estado; sus fichas oficiales permanecen en Gestión Documental.
BEGIN;
SET LOCAL gpr.org_purge = 'on';
DROP TABLE IF EXISTS doc_firma_interna, doc_firma_intencion, doc_declaracion, doc_origen_vinculo, doc_origen, doc_politica_historial, doc_politica CASCADE;
DROP FUNCTION IF EXISTS doc02_inmutable(), doc_origen_guard(), doc_politica_hist();
ALTER TABLE posicion_version_evento DROP CONSTRAINT IF EXISTS posicion_version_evento_tipo_rechazo;
ALTER TABLE posicion_version_evento DROP CONSTRAINT IF EXISTS posicion_version_evento_accion;
DELETE FROM posicion_version_evento WHERE action = 'FIRMA_PARCIAL';
ALTER TABLE posicion_version_evento ADD CONSTRAINT posicion_version_evento_accion CHECK (action IN ('ENVIAR_REVISION', 'REVISAR', 'APROBAR', 'RECHAZAR'));
ALTER TABLE posicion_version_evento DROP COLUMN IF EXISTS "tipoRechazo";
-- Guarda de versiones de DOC-01 (sin requisitos documentales).
CREATE OR REPLACE FUNCTION public.position_version_guard() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW."positionId" = OLD."positionId" AND NEW.version = OLD.version AND NEW."changeType" = OLD."changeType"
     AND NEW."effectiveDate" = OLD."effectiveDate" AND NEW.snapshot = OLD.snapshot AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW."performedBy" IS NOT DISTINCT FROM OLD."performedBy" AND NEW."performedAt" = OLD."performedAt"
     AND (OLD."performedByIdentity" IS NULL OR NEW."performedByIdentity" = OLD."performedByIdentity") THEN
    ok := NEW."approvalStatus" = OLD."approvalStatus"
       OR (OLD."approvalStatus" IN ('BORRADOR', 'NO_SOMETIDA') AND NEW."approvalStatus" = 'PENDIENTE_REVISION')
       OR (OLD."approvalStatus" = 'PENDIENTE_REVISION' AND NEW."approvalStatus" IN ('PENDIENTE_APROBACION', 'RECHAZADA'))
       OR (OLD."approvalStatus" = 'PENDIENTE_APROBACION' AND NEW."approvalStatus" IN ('APROBADA', 'RECHAZADA'));
    IF ok AND OLD."approvalStatus" IN ('APROBADA', 'RECHAZADA') AND NEW IS DISTINCT FROM OLD AND NEW."performedByIdentity" IS NOT DISTINCT FROM OLD."performedByIdentity" THEN ok := false; END IF;
    IF ok THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'ORG_GUARD: transición de aprobación no válida (% → %)', OLD."approvalStatus", NEW."approvalStatus";
  END IF;
  RAISE EXCEPTION 'ORG_GUARD: El historial de posiciones no se modifica ni elimina';
END $function$;
UPDATE gd_categoria SET active = FALSE WHERE id = 'gdcat_origen_posicion';
DELETE FROM "_prisma_migrations" WHERE migration_name = '20270110090000_doc02_origen_posiciones';
COMMIT;
