-- ORG-DEL: eliminación administrada de objetos de la estructura organizacional.
-- Migración de REGLAS (no modifica datos):
-- 1) El historial de unidades (OrgUnitVersion) y de posiciones (PositionVersion) sigue siendo inalterable: nunca se
--    actualiza. Solo admite DELETE cuando la sesión lo declara con gpr.org_purge = 'on', que fija exclusivamente el
--    servicio de eliminación (OrgDeleteService) dentro de la misma transacción en que elimina la unidad o posición dueña
--    del historial, y únicamente si el objeto no tiene referencias protegidas (contratos, liquidaciones, etc.).
-- 2) La eliminación de unidades, posiciones y denominaciones de nivel queda en la bitácora de datos maestros
--    (MasterDataHistory, acción ELIMINACION, con la copia completa del registro y el usuario), igual que ya ocurre con
--    centros de costo, cargos y establecimientos.

CREATE OR REPLACE FUNCTION public.org_unit_version_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ORG_GUARD: El historial de unidades organizacionales no se modifica ni elimina';
END $function$;

CREATE OR REPLACE FUNCTION public.position_version_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ORG_GUARD: El historial de posiciones no se modifica ni elimina';
END $function$;

DROP TRIGGER IF EXISTS "Department_history_delete" ON "Department";
CREATE TRIGGER "Department_history_delete" AFTER DELETE ON "Department" FOR EACH ROW EXECUTE FUNCTION master_data_history();

DROP TRIGGER IF EXISTS "Position_history_delete" ON "Position";
CREATE TRIGGER "Position_history_delete" AFTER DELETE ON "Position" FOR EACH ROW EXECUTE FUNCTION master_data_history();

DROP TRIGGER IF EXISTS "OrgLevelLabel_history_delete" ON "OrgLevelLabel";
CREATE TRIGGER "OrgLevelLabel_history_delete" AFTER DELETE ON "OrgLevelLabel" FOR EACH ROW EXECUTE FUNCTION master_data_history();
