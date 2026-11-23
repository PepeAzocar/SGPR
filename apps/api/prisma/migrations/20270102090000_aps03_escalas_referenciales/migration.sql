-- APS-03 (23-11-2026) — Escalas de sueldos base APS REFERENCIALES (plantillas sin empleador).
-- Migración ADITIVA. Permite conservar una escala publicada por un empleador que NO existe en GPR (p. ej. la Municipalidad
-- de Puchuncaví) con su fuente, huella y vigencia, sin crear la empresa ni vincularla a otro empleador.
-- Una escala REFERENCIAL: nace y permanece en BORRADOR, sus montos no se modifican, nunca se activa ni se usa en cálculos.

ALTER TABLE "ApsSalaryScale"
  ADD COLUMN "kind" VARCHAR(12) NOT NULL DEFAULT 'ENTIDAD',
  ADD COLUMN "name" VARCHAR(200),
  ADD COLUMN "originEmployerName" VARCHAR(200),
  ADD COLUMN "currency" VARCHAR(3) NOT NULL DEFAULT 'CLP',
  ADD COLUMN "referenceDate" DATE,
  ADD COLUMN "sourceUrl" VARCHAR(500),
  ADD COLUMN "sourceDocument" VARCHAR(300),
  ADD COLUMN "sourceSha256" VARCHAR(64),
  ADD COLUMN "importedBy" VARCHAR(150),
  ADD COLUMN "importedAt" TIMESTAMP(3),
  ADD COLUMN "importObservations" JSONB;
ALTER TABLE "ApsSalaryScale" ALTER COLUMN "legalEntityId" DROP NOT NULL;
ALTER TABLE "ApsSalaryScale" ADD CONSTRAINT "ApsSalaryScale_kind_check" CHECK ("kind" IN ('ENTIDAD', 'REFERENCIAL'));
ALTER TABLE "ApsSalaryScale" ADD CONSTRAINT "ApsSalaryScale_kind_entity_check" CHECK (("kind" = 'REFERENCIAL') = ("legalEntityId" IS NULL));
ALTER TABLE "ApsSalaryScale" ADD CONSTRAINT "ApsSalaryScale_reference_data_check" CHECK ("kind" = 'ENTIDAD' OR ("name" IS NOT NULL AND "originEmployerName" IS NOT NULL AND "sourceUrl" IS NOT NULL AND "sourceSha256" ~ '^[0-9a-f]{64}$' AND "referenceDate" IS NOT NULL AND "contentHash" IS NOT NULL AND "importedBy" IS NOT NULL));
-- Una versión por nombre de plantilla y un solo registro por contenido idéntico (idempotencia también en la base).
CREATE UNIQUE INDEX "ApsSalaryScale_reference_version_key" ON "ApsSalaryScale" ("name", "version") WHERE "kind" = 'REFERENCIAL';
CREATE UNIQUE INDEX "ApsSalaryScale_reference_content_key" ON "ApsSalaryScale" ("name", "sourceSha256", "contentHash") WHERE "kind" = 'REFERENCIAL';

ALTER TABLE "ApsBaseSalaryScale" ALTER COLUMN "administrativeEntityId" DROP NOT NULL;

-- Celdas: la entidad de la celda debe ser la de su escala (también nula en las referenciales); las celdas de una escala
-- referencial se insertan una sola vez (en la importación) y no se modifican ni eliminan.
CREATE OR REPLACE FUNCTION aps_matrix_cell_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT; ent TEXT; hdr TEXT; cell_ent TEXT; rec JSONB; fk TEXT; v_kind TEXT;
BEGIN
  fk := CASE WHEN TG_TABLE_NAME = 'ApsCareerLevel' THEN 'matrixId' ELSE 'scaleId' END;
  rec := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  hdr := rec->>fk;
  IF TG_TABLE_NAME = 'ApsCareerLevel' THEN
    SELECT status, "legalEntityId", 'ENTIDAD' INTO st, ent, v_kind FROM "ApsCareerMatrix" WHERE id = hdr;
  ELSE
    SELECT s.status, s."legalEntityId", s."kind" INTO st, ent, v_kind FROM "ApsSalaryScale" s WHERE s.id = hdr;
  END IF;
  IF hdr IS NULL THEN
    RAISE EXCEPTION 'APS: una celda de matriz debe pertenecer a una versión de matriz (no se admiten filas sueltas)' USING ERRCODE = 'P0001';
  END IF;
  IF st IS DISTINCT FROM 'BORRADOR' THEN
    RAISE EXCEPTION 'APS: la matriz % no está en BORRADOR (%); cambiar una celda exige una nueva versión completa', hdr, st USING ERRCODE = 'P0001';
  END IF;
  IF v_kind = 'REFERENCIAL' AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'APS: los montos de una escala referencial importada no se modifican ni se eliminan; importe una nueva versión' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  cell_ent := rec->>'administrativeEntityId';
  IF cell_ent IS DISTINCT FROM ent THEN
    RAISE EXCEPTION 'APS: la celda pertenece a otra entidad administradora que su matriz (V-12)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD)->>fk) IS DISTINCT FROM hdr THEN
    RAISE EXCEPTION 'APS: una celda no cambia de matriz' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- Encabezado referencial: el tipo y los datos de origen no cambian; nunca sale de BORRADOR.
CREATE OR REPLACE FUNCTION aps_reference_scale_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."kind" = 'REFERENCIAL' AND NOT aps_engine_on() THEN
      RAISE EXCEPTION 'APS: una escala referencial solo se registra mediante el importador oficial de Carrera APS' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."legalEntityId" IS DISTINCT FROM OLD."legalEntityId" THEN
    RAISE EXCEPTION 'APS: el tipo y el empleador de una escala no cambian' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."kind" = 'REFERENCIAL' THEN
    IF NEW.status <> 'BORRADOR' THEN
      RAISE EXCEPTION 'APS: una escala REFERENCIAL (sin empleador en GPR) permanece en BORRADOR: no se envía, aprueba ni activa' USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['updatedAt', 'validationReport']) <> (to_jsonb(OLD) - ARRAY['updatedAt', 'validationReport']) THEN
      RAISE EXCEPTION 'APS: los datos de una escala referencial importada no se modifican; importe una nueva versión' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aps_reference_scale_guard BEFORE INSERT OR UPDATE ON "ApsSalaryScale" FOR EACH ROW EXECUTE FUNCTION aps_reference_scale_guard();
