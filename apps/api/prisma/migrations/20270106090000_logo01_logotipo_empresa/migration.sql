-- LOGO-01: logotipo corporativo de cada empresa (multiempresa).
-- - Un logotipo por empresa, almacenado en la base (respaldado con ella) y asociado EXCLUSIVAMENTE a su empresa
--   (llave única por empresa; se elimina con la empresa). El archivo se conserva intacto (sin recompresión).
-- - Formatos admitidos: PNG, JPEG y WEBP; la API valida el contenido real (firma), el tamaño y las dimensiones.
-- - Cada carga, reemplazo o eliminación queda en la bitácora común (mantenedor_auditoria, entidad LegalEntityLogo).
-- - Los logotipos existentes como archivos estáticos (web/public/branding/legal-entities/<código>.png) se migran con
--   scripts/migrar-logotipos-estaticos.mjs (los archivos no se eliminan).
CREATE TABLE "LegalEntityLogo" (
    "legalEntityId" TEXT NOT NULL,
    "mimeType" VARCHAR(20) NOT NULL,
    "data" BYTEA NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "originalName" VARCHAR(200),
    "uploadedBy" VARCHAR(150) NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegalEntityLogo_pkey" PRIMARY KEY ("legalEntityId"),
    CONSTRAINT "LegalEntityLogo_mime_check" CHECK ("mimeType" IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT "LegalEntityLogo_size_check" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 2097152 AND "sizeBytes" = octet_length("data")),
    CONSTRAINT "LegalEntityLogo_dims_check" CHECK ("width" BETWEEN 16 AND 6000 AND "height" BETWEEN 16 AND 6000)
);
ALTER TABLE "LegalEntityLogo" ADD CONSTRAINT "LegalEntityLogo_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
