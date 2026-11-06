-- GPR-FE: artefactos de una solicitud de firma, separados de las versiones del documento.
-- El comprobante de una firma SIMULADA (proveedor MOCK) es evidencia de la solicitud, no una versión
-- del contrato: ya no se agrega al expediente como versión. El documento firmado por un proveedor real
-- sigue siendo el resultado documental (versión FIRMADO_PROVEEDOR) y además queda aquí referenciado.
-- Migración aditiva: no modifica solicitudes, versiones ni hashes existentes.

CREATE TABLE "fe_artefacto" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "versionId" TEXT,
    "storageKey" VARCHAR(300) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "mimeType" VARCHAR(100) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "isSimulation" BOOLEAN NOT NULL,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fe_artefacto_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fe_artefacto_requestId_kind_key" ON "fe_artefacto"("requestId", "kind");
ALTER TABLE "fe_artefacto" ADD CONSTRAINT "fe_artefacto_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "fe_solicitud"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fe_artefacto" ADD CONSTRAINT "fe_artefacto_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "gd_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tipos: un comprobante simulado solo existe en simulación y nunca es una versión del documento;
-- el documento firmado solo proviene de un proveedor real y siempre corresponde a una versión.
ALTER TABLE "fe_artefacto" ADD CONSTRAINT "fe_artefacto_tipo_chk" CHECK (
  ("kind" = 'COMPROBANTE_SIMULACION' AND "isSimulation" AND "versionId" IS NULL)
  OR ("kind" = 'DOCUMENTO_FIRMADO' AND NOT "isSimulation" AND "versionId" IS NOT NULL));

-- Evidencia append-only (misma protección que versiones y eventos).
CREATE TRIGGER fe_artefacto_inmutable BEFORE UPDATE OR DELETE ON "fe_artefacto" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
