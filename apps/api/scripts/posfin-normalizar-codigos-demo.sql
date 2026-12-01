-- POS-FIN (2026-12-01, autorizado por el usuario): unifica los códigos de catálogos de posiciones de la empresa de
-- demostración que tienen espacios alrededor del guion («DEMO - R0» → «DEMO-R0»). Solo cambia el código: los vínculos
-- usan el id interno. Cada cambio queda en MasterDataHistory (trigger PositionCatalogItem_history). Idempotente: si no
-- hay códigos con espacios no hace nada; si el código nuevo ya existe en el mismo catálogo, se detiene sin cambios.
BEGIN;
SELECT set_config('gpr.org_user', 'POS-FIN normalización de códigos (autorizada por el usuario)', true);
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM "PositionCatalogItem" a
   WHERE a.code ~ '^DEMO\s*-\s+' AND EXISTS (SELECT 1 FROM "PositionCatalogItem" b WHERE b."catalogType" = a."catalogType" AND b.id <> a.id
     AND b.code = regexp_replace(a.code, '^DEMO\s*-\s+', 'DEMO-'));
  IF n > 0 THEN RAISE EXCEPTION 'POS-FIN: % código(s) nuevos ya existen; no se aplica ningún cambio', n; END IF;
END $$;
UPDATE "PositionCatalogItem" SET code = regexp_replace(code, '^DEMO\s*-\s+', 'DEMO-'), "updatedAt" = now()
 WHERE code ~ '^DEMO\s*-\s+';
SELECT count(*) AS restantes_con_espacios FROM "PositionCatalogItem" WHERE code ~ '^DEMO\s*-\s+';
COMMIT;
