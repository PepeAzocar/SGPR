-- MNT-01b: asociación estructurada de Cargos con los catálogos Competencias y Requisitos de formación.
-- ADITIVA: crea una tabla de relación. No modifica ni borra los textos libres existentes de Cargo
-- (competencies / educationRequirements), que se conservan como detalle; no convierte datos.
CREATE TABLE "CargoCatalogItem" (
  "id" TEXT NOT NULL,
  "cargoId" TEXT NOT NULL,
  "catalogItemId" TEXT NOT NULL,
  "kind" VARCHAR(30) NOT NULL,
  "createdBy" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CargoCatalogItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CargoCatalogItem_kind_check" CHECK ("kind" IN ('COMPETENCY', 'EDUCATION_REQUIREMENT'))
);
CREATE UNIQUE INDEX "CargoCatalogItem_cargoId_catalogItemId_key" ON "CargoCatalogItem"("cargoId", "catalogItemId");
CREATE INDEX "CargoCatalogItem_catalogItemId_idx" ON "CargoCatalogItem"("catalogItemId");
ALTER TABLE "CargoCatalogItem" ADD CONSTRAINT "CargoCatalogItem_cargoId_fkey" FOREIGN KEY ("cargoId") REFERENCES "Cargo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CargoCatalogItem" ADD CONSTRAINT "CargoCatalogItem_catalogItemId_fkey" FOREIGN KEY ("catalogItemId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El elemento debe pertenecer al catálogo que indica «kind».
CREATE OR REPLACE FUNCTION public.cargo_catalog_item_validate() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PositionCatalogItem" WHERE id = NEW."catalogItemId" AND "catalogType" = NEW.kind) THEN
    RAISE EXCEPTION 'CARGO_CATALOG: el elemento indicado no pertenece al catálogo %', CASE NEW.kind WHEN 'COMPETENCY' THEN 'Competencias' ELSE 'Requisitos de formación' END;
  END IF;
  RETURN NEW;
END $function$;
CREATE TRIGGER "CargoCatalogItem_validate" BEFORE INSERT OR UPDATE ON "CargoCatalogItem" FOR EACH ROW EXECUTE FUNCTION cargo_catalog_item_validate();
