-- PROF-ESP-01: asociación de muchos a muchos entre Profesiones y Especialidades (catálogo PositionCatalogItem).
-- - Reutiliza los mantenedores existentes: no se duplican profesiones ni especialidades.
-- - La profesión que ya tenía cada especialidad ("parentId") se conserva como profesión principal y se carga como
--   su primera asociación (misma vigencia y estado). Ningún registro existente se modifica ni se elimina.
-- - Cada asociación tiene vigencia (desde/hasta), estado e historial append-only (MasterDataHistory, por trigger).
-- - Alcance de la especialidad (attributes.alcance): ESPECIFICA (por defecto; una o varias profesiones asociadas),
--   EXCLUSIVA (una sola profesión a la vez) o TRANSVERSAL (aplicable a cualquier profesión).
-- - La asociación describe el catálogo: no acredita profesionalmente a ningún colaborador.

CREATE TABLE "ProfessionSpecialty" (
    "id" TEXT NOT NULL,
    "professionId" TEXT NOT NULL,
    "specialtyId" TEXT NOT NULL,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "notes" VARCHAR(300),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProfessionSpecialty_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProfessionSpecialty_validity_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE INDEX "ProfessionSpecialty_professionId_idx" ON "ProfessionSpecialty"("professionId");
CREATE INDEX "ProfessionSpecialty_specialtyId_idx" ON "ProfessionSpecialty"("specialtyId");
ALTER TABLE "ProfessionSpecialty" ADD CONSTRAINT "ProfessionSpecialty_professionId_fkey" FOREIGN KEY ("professionId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProfessionSpecialty" ADD CONSTRAINT "ProfessionSpecialty_specialtyId_fkey" FOREIGN KEY ("specialtyId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad de la asociación (también ante escrituras fuera de la API).
CREATE FUNCTION profession_specialty_guard() RETURNS trigger AS $$
DECLARE ptype TEXT; stype TEXT; scope TEXT; other TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ORG_GUARD: Las asociaciones entre profesión y especialidad no se eliminan: se desactivan o se cierra su vigencia'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW."professionId" IS DISTINCT FROM OLD."professionId" OR NEW."specialtyId" IS DISTINCT FROM OLD."specialtyId") THEN
    RAISE EXCEPTION 'ORG_GUARD: La profesión y la especialidad de una asociación no se modifican: cierre la asociación y registre una nueva';
  END IF;
  SELECT "catalogType" INTO ptype FROM "PositionCatalogItem" WHERE id = NEW."professionId";
  SELECT "catalogType", attributes ->> 'alcance' INTO stype, scope FROM "PositionCatalogItem" WHERE id = NEW."specialtyId";
  IF ptype IS DISTINCT FROM 'PROFESSION' THEN RAISE EXCEPTION 'ORG_GUARD: La asociación debe referirse a una profesión'; END IF;
  IF stype IS DISTINCT FROM 'PROFESSIONAL_SPECIALTY' THEN RAISE EXCEPTION 'ORG_GUARD: La asociación debe referirse a una especialidad profesional'; END IF;
  IF NEW.status = 'ACTIVE' THEN
    IF EXISTS (SELECT 1 FROM "ProfessionSpecialty" x WHERE x.id <> NEW.id AND x.status = 'ACTIVE' AND x."professionId" = NEW."professionId" AND x."specialtyId" = NEW."specialtyId"
               AND x."effectiveFrom" <= coalesce(NEW."effectiveTo", 'infinity'::date) AND NEW."effectiveFrom" <= coalesce(x."effectiveTo", 'infinity'::date)) THEN
      RAISE EXCEPTION 'ORG_GUARD: Ya existe una asociación activa de esta profesión y especialidad con vigencia superpuesta';
    END IF;
    IF scope = 'EXCLUSIVA' THEN
      SELECT p.name INTO other FROM "ProfessionSpecialty" x JOIN "PositionCatalogItem" p ON p.id = x."professionId"
       WHERE x.id <> NEW.id AND x.status = 'ACTIVE' AND x."specialtyId" = NEW."specialtyId" AND x."professionId" <> NEW."professionId"
         AND x."effectiveFrom" <= coalesce(NEW."effectiveTo", 'infinity'::date) AND NEW."effectiveFrom" <= coalesce(x."effectiveTo", 'infinity'::date) LIMIT 1;
      IF other IS NOT NULL THEN RAISE EXCEPTION 'ORG_GUARD: La especialidad es exclusiva y ya está asociada a la profesión «%» en ese período', other; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "ProfessionSpecialty_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ProfessionSpecialty" FOR EACH ROW EXECUTE FUNCTION profession_specialty_guard();

-- Historial común de los mantenedores (append-only; la misma función que cargos, bandas y catálogos).
CREATE TRIGGER "ProfessionSpecialty_history" AFTER INSERT OR UPDATE OR DELETE ON "ProfessionSpecialty" FOR EACH ROW EXECUTE FUNCTION master_data_history();

-- Especialidad: alcance válido; una especialidad exclusiva no puede tener asociaciones activas superpuestas con
-- distintas profesiones; la profesión principal (parentId) siempre queda asociada (alta o cambio de principal).
CREATE FUNCTION profession_specialty_sync() RETURNS trigger AS $$
DECLARE scope TEXT; who TEXT; since DATE;
BEGIN
  IF NEW."catalogType" <> 'PROFESSIONAL_SPECIALTY' THEN RETURN NULL; END IF;
  scope := NEW.attributes ->> 'alcance';
  IF scope IS NOT NULL AND scope NOT IN ('ESPECIFICA', 'EXCLUSIVA', 'TRANSVERSAL') THEN RAISE EXCEPTION 'ORG_GUARD: Alcance de especialidad no reconocido: %', scope; END IF;
  who := coalesce(nullif(current_setting('gpr.org_user', true), ''), NEW."updatedBy");
  IF NEW."parentId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."parentId" IS DISTINCT FROM OLD."parentId") THEN
    since := CASE WHEN TG_OP = 'INSERT' THEN NEW."effectiveFrom" ELSE greatest(NEW."effectiveFrom", coalesce(nullif(current_setting('gpr.org_effective', true), '')::date, current_date)) END;
    IF scope = 'EXCLUSIVA' AND TG_OP = 'UPDATE' THEN
      -- Cambio de profesión principal de una especialidad exclusiva: se cierra la asociación con las demás profesiones.
      UPDATE "ProfessionSpecialty" SET "effectiveTo" = greatest("effectiveFrom", since - 1), "updatedBy" = who, "updatedAt" = now()
       WHERE "specialtyId" = NEW.id AND "professionId" <> NEW."parentId" AND status = 'ACTIVE' AND coalesce("effectiveTo", 'infinity'::date) >= since;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ProfessionSpecialty" x WHERE x."specialtyId" = NEW.id AND x."professionId" = NEW."parentId" AND x.status = 'ACTIVE'
                   AND x."effectiveFrom" <= coalesce(NEW."effectiveTo", 'infinity'::date) AND since <= coalesce(x."effectiveTo", 'infinity'::date)) THEN
      INSERT INTO "ProfessionSpecialty" (id, "professionId", "specialtyId", status, "effectiveFrom", "effectiveTo", notes, "createdBy", "updatedBy")
      VALUES ('psp_' || md5(NEW.id || NEW."parentId" || clock_timestamp()::text), NEW."parentId", NEW.id, CASE WHEN TG_OP = 'INSERT' THEN NEW.status ELSE 'ACTIVE' END,
              since, NEW."effectiveTo", 'Profesión principal de la especialidad', who, who);
    END IF;
  END IF;
  IF scope = 'EXCLUSIVA' AND EXISTS (
       SELECT 1 FROM "ProfessionSpecialty" a JOIN "ProfessionSpecialty" b ON b."specialtyId" = a."specialtyId" AND b."professionId" <> a."professionId" AND b.id > a.id
        WHERE a."specialtyId" = NEW.id AND a.status = 'ACTIVE' AND b.status = 'ACTIVE'
          AND a."effectiveFrom" <= coalesce(b."effectiveTo", 'infinity'::date) AND b."effectiveFrom" <= coalesce(a."effectiveTo", 'infinity'::date)) THEN
    RAISE EXCEPTION 'ORG_GUARD: Una especialidad exclusiva no puede quedar asociada a más de una profesión en el mismo período: cierre primero las demás asociaciones';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PositionCatalogItem_specialty_sync" AFTER INSERT OR UPDATE ON "PositionCatalogItem" FOR EACH ROW EXECUTE FUNCTION profession_specialty_sync();

-- Carga inicial: la relación existente especialidad → profesión pasa a ser su primera asociación (se conserva tal cual).
INSERT INTO "ProfessionSpecialty" (id, "professionId", "specialtyId", status, "effectiveFrom", "effectiveTo", notes, "createdBy", "updatedBy")
SELECT 'psp_' || md5(s.id || s."parentId"), s."parentId", s.id, s.status, s."effectiveFrom", s."effectiveTo", 'Profesión principal de la especialidad (relación existente)', 'PROF-ESP-01 (migración)', 'PROF-ESP-01 (migración)'
FROM "PositionCatalogItem" s
WHERE s."catalogType" = 'PROFESSIONAL_SPECIALTY' AND s."parentId" IS NOT NULL;
