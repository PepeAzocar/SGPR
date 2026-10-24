-- ORG-02: reorganizaciones en borrador (diseñador gráfico) y su publicación, inmediata o con fecha futura.
-- Los cambios se aplican sobre las mismas unidades (Department) y quedan en su historial de versiones.

CREATE TABLE "OrgReorganization" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    -- BORRADOR | PUBLICADA (programada) | APLICADA | DESCARTADA
    "status" VARCHAR(12) NOT NULL DEFAULT 'BORRADOR',
    "effectiveDate" DATE,
    "changes" JSONB NOT NULL DEFAULT '[]',
    "result" JSONB,
    "createdBy" VARCHAR(150),
    "publishedBy" VARCHAR(150),
    "publishedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrgReorganization_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgReorganization_status_check" CHECK ("status" IN ('BORRADOR','PUBLICADA','APLICADA','DESCARTADA')),
    CONSTRAINT "OrgReorganization_published_check" CHECK ("status" IN ('BORRADOR','DESCARTADA') OR ("effectiveDate" IS NOT NULL AND "publishedAt" IS NOT NULL))
);
CREATE INDEX "OrgReorganization_legalEntityId_status_idx" ON "OrgReorganization"("legalEntityId", "status");
ALTER TABLE "OrgReorganization" ADD CONSTRAINT "OrgReorganization_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Una reorganización publicada o aplicada no se modifica (salvo su aplicación) ni se elimina.
CREATE FUNCTION org_reorganization_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ORG_GUARD: Las reorganizaciones no se eliminan: descártelas'; END IF;
  IF OLD.status = 'APLICADA' OR OLD.status = 'DESCARTADA' THEN RAISE EXCEPTION 'ORG_GUARD: Una reorganización aplicada o descartada no se modifica'; END IF;
  IF OLD.status = 'PUBLICADA' AND NOT (NEW.status IN ('APLICADA','DESCARTADA') AND NEW.changes = OLD.changes AND NEW."effectiveDate" = OLD."effectiveDate") THEN
    RAISE EXCEPTION 'ORG_GUARD: Una reorganización publicada solo puede aplicarse o descartarse';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "OrgReorganization_guard" BEFORE UPDATE OR DELETE ON "OrgReorganization" FOR EACH ROW EXECUTE FUNCTION org_reorganization_guard();

-- Permiso de publicación (consulta = people.view; diseño = people.manage).
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_org_publish','org.publish','Publicar reorganizaciones','ORGANIZATION','Publicar (inmediata o con fecha futura) reorganizaciones preparadas en borrador',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p WHERE r.code = 'SYSTEM_ADMIN' AND p.code = 'org.publish'
ON CONFLICT DO NOTHING;
