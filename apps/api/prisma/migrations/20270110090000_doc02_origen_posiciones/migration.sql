-- DOC-02 — Documento de origen y autorización, declaraciones de responsabilidad, firma electrónica simple interna
-- (TOTP) y políticas documentales y de firma. Diseño transversal (objetoTipo) aplicado ahora solo a posiciones.
-- Aditiva: no modifica ni elimina versiones, documentos ni eventos existentes. Reversión: docs/posiciones/DOC-02_reversion.sql
-- Regla rectora: la autoridad define y autoriza; el operador registra; el revisor verifica; el aprobador certifica y firma.

-- ── Políticas documentales y de firma (por empresa y procedimiento; legalEntityId NULL = política base) ──────────
CREATE TABLE doc_politica (
  id TEXT PRIMARY KEY,
  "legalEntityId" TEXT REFERENCES "LegalEntity"(id) ON DELETE RESTRICT,
  procedimiento VARCHAR(40) NOT NULL,
  movimiento VARCHAR(20) NOT NULL,
  "documentoObligatorio" BOOLEAN NOT NULL DEFAULT TRUE,
  "tiposAceptados" TEXT[] NOT NULL,
  "rolesCompetentes" TEXT[] NOT NULL DEFAULT '{}',
  "modalidadFirma" VARCHAR(20) NOT NULL DEFAULT 'FES_TOTP',
  "firmasRequeridas" INT NOT NULL DEFAULT 1,
  "exigeComplementarioSiInsuficiente" BOOLEAN NOT NULL DEFAULT TRUE,
  "fechaEfectivaDebeCoincidir" BOOLEAN NOT NULL DEFAULT TRUE,
  validaciones JSONB NOT NULL DEFAULT '{}'::jsonb,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  "creadoPor" VARCHAR(150) NOT NULL,
  "creadoEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "modificadoPor" VARCHAR(150),
  "modificadoEn" TIMESTAMPTZ(3),
  -- Mínimos no reducibles: documento de origen obligatorio, complementario ante insuficiencia, al menos una firma GPR.
  CONSTRAINT doc_politica_minimos CHECK ("documentoObligatorio" AND "exigeComplementarioSiInsuficiente" AND "fechaEfectivaDebeCoincidir" AND "firmasRequeridas" BETWEEN 1 AND 5 AND cardinality("tiposAceptados") >= 1),
  CONSTRAINT doc_politica_procedimiento CHECK (procedimiento IN ('POSICION')),
  CONSTRAINT doc_politica_movimiento CHECK (movimiento IN ('CREACION', 'MODIFICACION', 'SUPRESION', 'REGULARIZACION')),
  CONSTRAINT doc_politica_modalidad CHECK ("modalidadFirma" IN ('FES_TOTP', 'FEA')),
  CONSTRAINT doc_politica_tipos CHECK ("tiposAceptados" <@ ARRAY['FDSPO', 'RESOLUCION', 'DECRETO', 'ACUERDO_DIRECTORIO', 'ACTA', 'OTRO']::text[])
);
CREATE UNIQUE INDEX doc_politica_unica ON doc_politica (coalesce("legalEntityId", '*'), procedimiento, movimiento);
CREATE TABLE doc_politica_historial (
  id BIGSERIAL PRIMARY KEY, "politicaId" TEXT NOT NULL, anterior JSONB, nueva JSONB NOT NULL, usuario VARCHAR(150), "registradoEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION doc_politica_hist() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'DOC_GUARD: las políticas documentales no se eliminan; desactívelas'; END IF;
  INSERT INTO doc_politica_historial ("politicaId", anterior, nueva, usuario)
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW), coalesce(NEW."modificadoPor", NEW."creadoPor"));
  RETURN NEW;
END $f$;
CREATE TRIGGER doc_politica_historial_trg BEFORE INSERT OR UPDATE OR DELETE ON doc_politica FOR EACH ROW EXECUTE FUNCTION doc_politica_hist();

INSERT INTO doc_politica (id, "legalEntityId", procedimiento, movimiento, "tiposAceptados", "modalidadFirma", "firmasRequeridas", "creadoPor")
SELECT 'dpol_base_pos_' || lower(m), NULL, 'POSICION', m, ARRAY['FDSPO', 'RESOLUCION', 'DECRETO', 'ACUERDO_DIRECTORIO', 'ACTA', 'OTRO'], 'FES_TOTP', 1, 'DOC-02'
FROM unnest(ARRAY['CREACION', 'MODIFICACION', 'SUPRESION', 'REGULARIZACION']) m;

-- ── Documento de origen y autorización (habilitante) ─────────────────────────────────────────────────────────
CREATE TABLE doc_origen (
  id TEXT PRIMARY KEY,
  numero VARCHAR(30) NOT NULL UNIQUE,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"(id) ON DELETE RESTRICT,
  "objetoTipo" VARCHAR(20) NOT NULL DEFAULT 'POSICION',
  "positionId" TEXT REFERENCES "Position"(id) ON DELETE RESTRICT,
  movimiento VARCHAR(20) NOT NULL,
  "tipoDocumento" VARCHAR(30) NOT NULL,
  "numeroDocumento" VARCHAR(80) NOT NULL,
  "fechaEmision" DATE NOT NULL,
  "fechaAutorizacion" DATE NOT NULL,
  "autoridadNombre" VARCHAR(200) NOT NULL,
  "autoridadCargo" VARCHAR(200) NOT NULL,
  "autoridadRun" VARCHAR(12),
  "fechaEfectiva" DATE NOT NULL,
  "modalidadFirmaOrigen" VARCHAR(30) NOT NULL,
  "firmaEmbebida" BOOLEAN NOT NULL DEFAULT FALSE,
  "estadoVerificacionFirma" VARCHAR(30) NOT NULL,
  "contenidoSuficiente" BOOLEAN NOT NULL,
  "gdDocumentId" TEXT NOT NULL,
  "gdVersionId" TEXT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  complementarios JSONB NOT NULL DEFAULT '[]'::jsonb,
  observaciones VARCHAR(2000),
  "referenciaVersion" INT,
  estado VARCHAR(20) NOT NULL DEFAULT 'REGISTRADO',
  "estadoMotivo" VARCHAR(500),
  "registradoPor" VARCHAR(150) NOT NULL,
  "registradoPorIdentity" JSONB,
  "registradoEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT doc_origen_objeto CHECK ("objetoTipo" IN ('POSICION')),
  CONSTRAINT doc_origen_movimiento CHECK (movimiento IN ('CREACION', 'MODIFICACION', 'SUPRESION', 'REGULARIZACION')),
  CONSTRAINT doc_origen_tipo CHECK ("tipoDocumento" IN ('FDSPO', 'RESOLUCION', 'DECRETO', 'ACUERDO_DIRECTORIO', 'ACTA', 'OTRO')),
  CONSTRAINT doc_origen_firma CHECK ("modalidadFirmaOrigen" IN ('MANUSCRITA_DIGITALIZADA', 'ELECTRONICA_SIMPLE', 'ELECTRONICA_AVANZADA')),
  CONSTRAINT doc_origen_verif CHECK ("estadoVerificacionFirma" IN ('NO_APLICA_MANUSCRITA', 'FIRMA_EMBEBIDA_NO_VALIDADA', 'SIN_FIRMA_EMBEBIDA', 'VERIFICADA')),
  CONSTRAINT doc_origen_estado CHECK (estado IN ('REGISTRADO', 'OBSERVADO_DEFINICION', 'ANULADO')),
  CONSTRAINT doc_origen_fechas CHECK ("fechaAutorizacion" >= "fechaEmision"),
  CONSTRAINT doc_origen_sha CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT doc_origen_complementario CHECK ("contenidoSuficiente" OR jsonb_array_length(complementarios) >= 1),
  CONSTRAINT doc_origen_posicion CHECK (movimiento = 'CREACION' OR "positionId" IS NOT NULL)
);
CREATE INDEX doc_origen_posicion_idx ON doc_origen ("positionId");
CREATE INDEX doc_origen_empresa_idx ON doc_origen ("legalEntityId", "registradoEn");
-- Inmutable: solo se fija una vez la posición creada (NULL → id) y cambia el estado con motivo. Nunca se elimina.
CREATE OR REPLACE FUNCTION doc_origen_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'DOC_GUARD: un documento de origen no se elimina';
  END IF;
  IF (to_jsonb(NEW) - 'positionId' - 'estado' - 'estadoMotivo') IS DISTINCT FROM (to_jsonb(OLD) - 'positionId' - 'estado' - 'estadoMotivo')
     OR (OLD."positionId" IS NOT NULL AND NEW."positionId" IS DISTINCT FROM OLD."positionId")
     OR (NEW.estado IS DISTINCT FROM OLD.estado AND (OLD.estado <> 'REGISTRADO' OR length(trim(coalesce(NEW."estadoMotivo", ''))) = 0)) THEN
    RAISE EXCEPTION 'DOC_GUARD: el documento de origen es inmutable (sustitución documental no permitida)';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER doc_origen_guard_trg BEFORE UPDATE OR DELETE ON doc_origen FOR EACH ROW EXECUTE FUNCTION doc_origen_guard();

-- Vínculo versión ↔ documento de origen (una versión tiene un único respaldo; un respaldo puede sustentar una
-- versión corregida por error de registro).
CREATE TABLE doc_origen_vinculo (
  id TEXT PRIMARY KEY,
  "origenId" TEXT NOT NULL REFERENCES doc_origen(id) ON DELETE RESTRICT,
  "objetoTipo" VARCHAR(30) NOT NULL DEFAULT 'POSICION_VERSION',
  "versionId" TEXT NOT NULL UNIQUE REFERENCES "PositionVersion"(id) ON DELETE RESTRICT,
  "positionId" TEXT NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  "vinculadoPor" VARCHAR(150) NOT NULL,
  "vinculadoPorIdentity" JSONB,
  "vinculadoEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT doc_origen_vinculo_tipo CHECK (tipo IN ('REGISTRO', 'CORRECCION', 'REGULARIZACION'))
);
CREATE INDEX doc_origen_vinculo_origen ON doc_origen_vinculo ("origenId");

-- ── Declaraciones de responsabilidad (operador, revisor, aprobador) ───────────────────────────────────────────
CREATE TABLE doc_declaracion (
  id TEXT PRIMARY KEY,
  "objetoTipo" VARCHAR(30) NOT NULL DEFAULT 'POSICION_VERSION',
  "versionId" TEXT NOT NULL REFERENCES "PositionVersion"(id) ON DELETE RESTRICT,
  rol VARCHAR(20) NOT NULL,
  texto TEXT NOT NULL,
  "contenidoSha256" CHAR(64) NOT NULL,
  "origenId" TEXT REFERENCES doc_origen(id) ON DELETE RESTRICT,
  usuario VARCHAR(150) NOT NULL,
  "usuarioIdentity" JSONB,
  "declaradoEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT doc_declaracion_rol CHECK (rol IN ('OPERADOR', 'REVISOR', 'APROBADOR'))
);
CREATE INDEX doc_declaracion_version ON doc_declaracion ("versionId", rol);

-- ── Firma electrónica simple interna (TOTP) y su intención de firma de un solo uso ────────────────────────────
CREATE TABLE doc_firma_intencion (
  id TEXT PRIMARY KEY,
  "versionId" TEXT NOT NULL REFERENCES "PositionVersion"(id) ON DELETE RESTRICT,
  usuario VARCHAR(150) NOT NULL,
  "userId" TEXT NOT NULL,
  "emitidaEn" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "expiraEn" TIMESTAMPTZ(3) NOT NULL,
  "usadaEn" TIMESTAMPTZ(3),
  resultado VARCHAR(20)
);
CREATE TABLE doc_firma_interna (
  id TEXT PRIMARY KEY,
  "objetoTipo" VARCHAR(30) NOT NULL DEFAULT 'POSICION_VERSION',
  "versionId" TEXT NOT NULL REFERENCES "PositionVersion"(id) ON DELETE RESTRICT,
  "legalEntityId" TEXT NOT NULL,
  rol VARCHAR(30) NOT NULL DEFAULT 'APROBACION_GPR',
  modalidad VARCHAR(20) NOT NULL,
  firmante VARCHAR(150) NOT NULL,
  "firmanteUserId" TEXT NOT NULL,
  "firmanteRun" VARCHAR(12),
  "firmanteIdentity" JSONB,
  "intencionId" TEXT NOT NULL UNIQUE REFERENCES doc_firma_intencion(id) ON DELETE RESTRICT,
  "totpPaso" BIGINT NOT NULL,
  "declaracionId" TEXT NOT NULL REFERENCES doc_declaracion(id) ON DELETE RESTRICT,
  "contenidoSha256" CHAR(64) NOT NULL,
  "documentoSha256" CHAR(64) NOT NULL,
  "origenId" TEXT NOT NULL REFERENCES doc_origen(id) ON DELETE RESTRICT,
  "origenSha256" CHAR(64) NOT NULL,
  "gdDocumentId" TEXT,
  "gdVersionId" TEXT,
  "evidenciaSha256" CHAR(64) NOT NULL,
  "firmadoEn" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT doc_firma_modalidad CHECK (modalidad IN ('FES_TOTP')),
  CONSTRAINT doc_firma_rol CHECK (rol IN ('APROBACION_GPR')),
  -- Un mismo código TOTP (paso) no autoriza dos firmas de la misma persona.
  CONSTRAINT doc_firma_totp_unico UNIQUE ("firmanteUserId", "totpPaso")
);
CREATE INDEX doc_firma_version ON doc_firma_interna ("versionId");

-- Inmutabilidad (declaraciones, vínculos y firmas). La purga ORG-DEL de una posición conserva su excepción.
CREATE OR REPLACE FUNCTION doc02_inmutable() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME = 'doc_firma_intencion' AND TG_OP = 'UPDATE' AND OLD."usadaEn" IS NULL
     AND (to_jsonb(NEW) - 'usadaEn' - 'resultado') = (to_jsonb(OLD) - 'usadaEn' - 'resultado') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'DOC_GUARD: % es inmutable', TG_TABLE_NAME;
END $f$;
CREATE TRIGGER doc_origen_vinculo_inmutable BEFORE UPDATE OR DELETE ON doc_origen_vinculo FOR EACH ROW EXECUTE FUNCTION doc02_inmutable();
CREATE TRIGGER doc_declaracion_inmutable BEFORE UPDATE OR DELETE ON doc_declaracion FOR EACH ROW EXECUTE FUNCTION doc02_inmutable();
CREATE TRIGGER doc_firma_interna_inmutable BEFORE UPDATE OR DELETE ON doc_firma_interna FOR EACH ROW EXECUTE FUNCTION doc02_inmutable();
CREATE TRIGGER doc_firma_intencion_inmutable BEFORE UPDATE OR DELETE ON doc_firma_intencion FOR EACH ROW EXECUTE FUNCTION doc02_inmutable();

-- ── Rechazo: tipo de error (registro / definición organizacional) ──────────────────────────────────────────────
ALTER TABLE posicion_version_evento ADD COLUMN "tipoRechazo" VARCHAR(20);
ALTER TABLE posicion_version_evento ADD CONSTRAINT posicion_version_evento_tipo_rechazo CHECK ("tipoRechazo" IS NULL OR "tipoRechazo" IN ('ERROR_REGISTRO', 'ERROR_DEFINICION'));
ALTER TABLE posicion_version_evento DROP CONSTRAINT posicion_version_evento_accion;
ALTER TABLE posicion_version_evento ADD CONSTRAINT posicion_version_evento_accion CHECK (action IN ('ENVIAR_REVISION', 'REVISAR', 'APROBAR', 'RECHAZAR', 'FIRMA_PARCIAL'));

-- ── Guarda de versiones: el backend no puede saltarse el respaldo documental, las declaraciones ni la firma ────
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
    -- DOC-02: requisitos documentales de cada transición.
    IF ok AND NEW."approvalStatus" = 'PENDIENTE_REVISION' AND OLD."approvalStatus" <> 'PENDIENTE_REVISION' THEN
      IF NOT EXISTS (SELECT 1 FROM doc_origen_vinculo l JOIN doc_origen o ON o.id = l."origenId" WHERE l."versionId" = NEW.id AND o.estado = 'REGISTRADO') THEN
        RAISE EXCEPTION 'DOC_GUARD: la versión no tiene documento de origen y autorización vigente: no puede enviarse a revisión';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM doc_declaracion d WHERE d."versionId" = NEW.id AND d.rol = 'OPERADOR') THEN
        RAISE EXCEPTION 'DOC_GUARD: falta la declaración de concordancia del operador';
      END IF;
    END IF;
    IF ok AND NEW."approvalStatus" = 'PENDIENTE_APROBACION' AND OLD."approvalStatus" <> 'PENDIENTE_APROBACION'
       AND NOT EXISTS (SELECT 1 FROM doc_declaracion d WHERE d."versionId" = NEW.id AND d.rol = 'REVISOR') THEN
      RAISE EXCEPTION 'DOC_GUARD: falta la declaración de verificación del revisor';
    END IF;
    IF ok AND NEW."approvalStatus" = 'APROBADA' AND OLD."approvalStatus" <> 'APROBADA' THEN
      IF NOT EXISTS (SELECT 1 FROM doc_declaracion d WHERE d."versionId" = NEW.id AND d.rol = 'APROBADOR')
         OR NOT EXISTS (SELECT 1 FROM doc_firma_interna f WHERE f."versionId" = NEW.id AND f."gdVersionId" IS NOT NULL)
         OR NOT EXISTS (SELECT 1 FROM gd_documento g WHERE g."sourceType" = 'FICHA_POSICION' AND g."sourceId" = NEW.id AND g."isSimulation" = FALSE AND g."isOfficial") THEN
        RAISE EXCEPTION 'DOC_GUARD: la aprobación exige la certificación del aprobador, su firma electrónica y la ficha oficial conservada';
      END IF;
    END IF;
    IF ok THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'ORG_GUARD: transición de aprobación no válida (% → %)', OLD."approvalStatus", NEW."approvalStatus";
  END IF;
  RAISE EXCEPTION 'ORG_GUARD: El historial de posiciones no se modifica ni elimina';
END $function$;

-- ── Categoría documental de los documentos de origen (Gestión Documental) ──────────────────────────────────────
INSERT INTO gd_categoria (id, code, name, description, "documentKind", "legalEntityId", "isOfficial", "signaturePolicy", "deliveryRequired", "allowUpload", sensitive, active, "createdBy", "createdAt", "updatedAt")
VALUES ('gdcat_origen_posicion', 'ORIGEN_POSICION', 'Documento de origen y autorización de posición', 'Documento habilitante (FDSPO, resolución, decreto, acuerdo, acta) firmado por la autoridad competente y sus complementarios', 'ORIGEN_POSICION', NULL, TRUE, 'OPCIONAL', FALSE, FALSE, TRUE, TRUE, 'DOC-02', now(), now())
ON CONFLICT (id) DO NOTHING;
