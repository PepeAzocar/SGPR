-- GPR — Portal del Colaborador: autenticación propia del portal, feriado legal, descansos compensatorios,
-- motivos de ausencia, certificados laborales, notificaciones, normas versionadas y Agente Auditor.
-- Migración NO destructiva: solo crea tablas, índices, funciones, triggers y filas de catálogo nuevas.
-- No modifica ni elimina datos existentes. Los saldos NUNCA se almacenan: se derivan de registros
-- inmutables (movimientos aprobados con doble control + solicitudes resueltas).

-- ══ 1. Autenticación del portal (separada de la sesión administrativa por JWT) ══════════════════
CREATE TABLE "portal_credencial" (
  "userId"              TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE RESTRICT,
  "failedCount"         INTEGER NOT NULL DEFAULT 0,
  "lockedUntil"         TIMESTAMP(3),
  "lastLoginAt"         TIMESTAMP(3),
  "passwordChangedAt"   TIMESTAMP(3),
  "mfaSecretEnc"        TEXT,
  "mfaPendingSecretEnc" TEXT,
  "mfaEnabledAt"        TIMESTAMP(3),
  "mfaLastStep"         BIGINT,
  "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "portal_sesion" (
  "id"            TEXT PRIMARY KEY,
  "userId"        TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "tokenHash"     CHAR(64) NOT NULL UNIQUE,
  "csrfHash"      CHAR(64) NOT NULL,
  "mfaPending"    BOOLEAN NOT NULL DEFAULT false,
  "mfaAttempts"   INTEGER NOT NULL DEFAULT 0,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt"     TIMESTAMP(3) NOT NULL,
  "revokedAt"     TIMESTAMP(3),
  "revokedReason" VARCHAR(60),
  "ip"            VARCHAR(64),
  "userAgent"     VARCHAR(300)
);
CREATE INDEX "portal_sesion_user_idx" ON "portal_sesion" ("userId", "revokedAt");

-- Enlaces de un solo uso: solo se guarda el SHA-256 del token; el token viaja únicamente en el correo.
CREATE TABLE "portal_token" (
  "id"            TEXT PRIMARY KEY,
  "userId"        TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "purpose"       VARCHAR(20) NOT NULL CHECK ("purpose" IN ('RECUPERACION')),
  "tokenHash"     CHAR(64) NOT NULL UNIQUE,
  "expiresAt"     TIMESTAMP(3) NOT NULL,
  "usedAt"        TIMESTAMP(3),
  "invalidatedAt" TIMESTAMP(3),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ip"            VARCHAR(64)
);
CREATE INDEX "portal_token_user_idx" ON "portal_token" ("userId", "purpose");

-- Un token usado o invalidado no vuelve a quedar disponible; nada más es modificable; no se elimina.
CREATE OR REPLACE FUNCTION portal_token_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PORTAL_TOKEN_SIN_ELIMINACION' USING ERRCODE = 'P0001'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."userId" <> OLD."userId" OR NEW."purpose" <> OLD."purpose" OR NEW."tokenHash" <> OLD."tokenHash"
     OR NEW."expiresAt" <> OLD."expiresAt" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'PORTAL_TOKEN_INMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF (OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt")
     OR (OLD."invalidatedAt" IS NOT NULL AND NEW."invalidatedAt" IS DISTINCT FROM OLD."invalidatedAt") THEN
    RAISE EXCEPTION 'PORTAL_TOKEN_YA_CONSUMIDO' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER portal_token_control BEFORE UPDATE OR DELETE ON "portal_token" FOR EACH ROW EXECUTE FUNCTION portal_token_control();

-- Intentos de autenticación: el correo se registra como SHA-256 (no se revela si existe una cuenta).
CREATE TABLE "portal_intento" (
  "id"        TEXT PRIMARY KEY,
  "userId"    TEXT,
  "emailHash" CHAR(64) NOT NULL,
  "ip"        VARCHAR(64),
  "kind"      VARCHAR(20) NOT NULL CHECK ("kind" IN ('LOGIN', 'MFA', 'RECUPERACION', 'RESTABLECER')),
  "result"    VARCHAR(30) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "portal_intento_email_idx" ON "portal_intento" ("emailHash", "createdAt");
CREATE INDEX "portal_intento_ip_idx" ON "portal_intento" ("ip", "createdAt");
CREATE TRIGGER portal_intento_inmutable BEFORE UPDATE OR DELETE ON "portal_intento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 2. Trazabilidad verificable (cadena de hashes) ══════════════════════════════════════════════
CREATE TABLE "col_auditoria" (
  "id"            BIGSERIAL PRIMARY KEY,
  "occurredAt"    TIMESTAMP(3) NOT NULL,
  "actorUserId"   TEXT,
  "actorEmail"    VARCHAR(255),
  "channel"       VARCHAR(10) NOT NULL CHECK ("channel" IN ('PORTAL', 'ADMIN', 'SISTEMA', 'PUBLICO')),
  "employeeId"    TEXT,
  "legalEntityId" TEXT,
  "eventType"     VARCHAR(60) NOT NULL,
  "entity"        VARCHAR(40),
  "entityId"      TEXT,
  "before"        JSONB,
  "after"         JSONB,
  "documentId"    TEXT,
  "result"        VARCHAR(10) NOT NULL CHECK ("result" IN ('OK', 'RECHAZADO', 'ERROR')),
  "detail"        JSONB,
  "prevHash"      CHAR(64),
  "hash"          CHAR(64) NOT NULL UNIQUE
);
CREATE INDEX "col_auditoria_employee_idx" ON "col_auditoria" ("employeeId", "occurredAt");
CREATE INDEX "col_auditoria_event_idx" ON "col_auditoria" ("eventType", "occurredAt");
CREATE TRIGGER col_auditoria_inmutable BEFORE UPDATE OR DELETE ON "col_auditoria" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 3. Notificaciones internas y correo saliente (sin datos salariales ni enlaces secretos guardados) ═
CREATE TABLE "col_notificacion" (
  "id"          TEXT PRIMARY KEY,
  "userId"      TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "employeeId"  TEXT,
  "kind"        VARCHAR(40) NOT NULL,
  "title"       VARCHAR(150) NOT NULL,
  "body"        VARCHAR(500) NOT NULL,
  "link"        VARCHAR(200),
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt"      TIMESTAMP(3),
  "emailStatus" VARCHAR(20) NOT NULL DEFAULT 'NO_APLICA' CHECK ("emailStatus" IN ('NO_APLICA', 'ENVIADO', 'SIN_CANAL', 'ERROR'))
);
CREATE INDEX "col_notificacion_user_idx" ON "col_notificacion" ("userId", "createdAt");

CREATE TABLE "col_correo" (
  "id"         TEXT PRIMARY KEY,
  "toAddress"  VARCHAR(255) NOT NULL,
  "subject"    VARCHAR(200) NOT NULL,
  "purpose"    VARCHAR(40) NOT NULL,
  "status"     VARCHAR(20) NOT NULL CHECK ("status" IN ('ENVIADO', 'SIN_CANAL', 'ERROR')),
  "channel"    VARCHAR(20),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "error"      VARCHAR(300)
);
CREATE TRIGGER col_correo_inmutable BEFORE UPDATE OR DELETE ON "col_correo" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 4. Normas legales versionadas (fuente, artículo y vigencia) ═════════════════════════════════
CREATE TABLE "nl_norma" (
  "id"            TEXT PRIMARY KEY,
  "code"          VARCHAR(60) NOT NULL,
  "version"       INTEGER NOT NULL,
  "name"          VARCHAR(200) NOT NULL,
  "numericValue"  NUMERIC(12, 4),
  "unit"          VARCHAR(30),
  "article"       VARCHAR(80) NOT NULL,
  "sourceName"    VARCHAR(200) NOT NULL,
  "sourceUrl"     VARCHAR(300),
  "effectiveFrom" DATE NOT NULL,
  "effectiveTo"   DATE,
  "status"        VARCHAR(15) NOT NULL CHECK ("status" IN ('VIGENTE', 'POR_VALIDAR', 'DEROGADA')),
  "notes"         VARCHAR(800),
  "createdBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("code", "version")
);
-- Un valor normativo no se reescribe: se crea una versión nueva. Solo cambian estado y término de vigencia.
CREATE OR REPLACE FUNCTION nl_norma_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'NL_NORMA_SIN_ELIMINACION: cree una versión nueva' USING ERRCODE = 'P0001'; END IF;
  IF NEW."code" <> OLD."code" OR NEW."version" <> OLD."version" OR NEW."numericValue" IS DISTINCT FROM OLD."numericValue"
     OR NEW."article" <> OLD."article" OR NEW."sourceName" <> OLD."sourceName" OR NEW."effectiveFrom" <> OLD."effectiveFrom" THEN
    RAISE EXCEPTION 'NL_NORMA_INMUTABLE: el valor y su fuente no se modifican; cree una versión nueva' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER nl_norma_control BEFORE UPDATE OR DELETE ON "nl_norma" FOR EACH ROW EXECUTE FUNCTION nl_norma_control();

INSERT INTO "nl_norma" ("id", "code", "version", "name", "numericValue", "unit", "article", "sourceName", "sourceUrl", "effectiveFrom", "status", "notes", "createdBy") VALUES
('nl_vac_base_1', 'VAC_DIAS_BASE', 1, 'Feriado anual ordinario', 15, 'dias_habiles', 'Art. 67 inc. 1', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'Trabajadores con más de un año de servicio: quince días hábiles con remuneración íntegra.', 'migracion'),
('nl_vac_zona_1', 'VAC_DIAS_ZONA_EXTREMA', 1, 'Feriado anual en regiones de Aysén, Magallanes y provincia de Palena', 20, 'dias_habiles', 'Art. 67 inc. 2', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'Se aplica cuando la empresa declara que los servicios se prestan en esas zonas (configuración por empresa).', 'migracion'),
('nl_vac_prog_umbral_1', 'VAC_PROG_ANIOS_UMBRAL', 1, 'Feriado progresivo: años de trabajo exigidos', 10, 'anios', 'Art. 68', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'Diez años de trabajo, para uno o más empleadores, continuos o no.', 'migracion'),
('nl_vac_prog_cada_1', 'VAC_PROG_CADA_ANIOS', 1, 'Feriado progresivo: un día adicional por cada tres nuevos años', 3, 'anios', 'Art. 68', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', NULL, 'migracion'),
('nl_vac_prog_prev_1', 'VAC_PROG_MAX_ANIOS_PREVIOS', 1, 'Feriado progresivo: máximo de años con empleadores anteriores', 10, 'anios', 'Art. 68', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'Los años anteriores deben acreditarse documentalmente (reconocimiento aprobado con doble control).', 'migracion'),
('nl_vac_sabado_1', 'VAC_SABADO_INHABIL', 1, 'El sábado se considera siempre inhábil para el feriado', 1, 'booleano', 'Art. 69', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', NULL, 'migracion'),
('nl_vac_fraccion_1', 'VAC_FRACCION_MIN_CONTINUA', 1, 'Feriado continuo: el exceso sobre diez días hábiles puede fraccionarse de común acuerdo', 10, 'dias_habiles', 'Art. 70 inc. 1', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'GPR no impide solicitar fracciones: las marca como «requiere acuerdo de fraccionamiento»; la aprobación constituye el acuerdo.', 'migracion'),
('nl_vac_acum_1', 'VAC_MAX_PERIODOS_ACUMULADOS', 1, 'Acumulación del feriado hasta por dos períodos consecutivos', 2, 'periodos', 'Art. 70 inc. 2', 'Código del Trabajo (DFL 1, 2002)', 'https://www.bcn.cl/leychile/navegar?idNorma=207436', '2002-01-16', 'VIGENTE', 'GPR nunca elimina días acumulados: el Agente Auditor informa al empleador cuando hay dos períodos acumulados.', 'migracion'),
('nl_vac_prop_1', 'VAC_PROPORCIONAL_DIVISOR_MESES', 1, 'Feriado proporcional: días anuales / 12 por mes trabajado (fracción de mes en treintavos)', 12, 'meses', 'Art. 73 inc. 3', 'Código del Trabajo; criterio de cálculo de la Dirección del Trabajo', NULL, '2002-01-16', 'POR_VALIDAR', 'Método de cálculo usado para el saldo devengado y el feriado proporcional al término. Validar el tratamiento de fracciones con asesoría laboral antes del finiquito definitivo.', 'migracion'),
('nl_dc_factor_1', 'DC_FACTOR_DESCANSO', 1, 'Descanso compensatorio: horas de descanso por hora extraordinaria', 1.5, 'horas', 'Art. 32 (texto Ley 21.561)', 'Código del Trabajo modificado por Ley 21.561', NULL, '2024-04-26', 'POR_VALIDAR', 'Requiere pacto escrito. Confirmar el texto vigente del art. 32 y la fecha de vigencia aplicable antes de usar en producción.', 'migracion'),
('nl_dc_max_1', 'DC_MAX_DIAS_ANUALIDAD', 1, 'Descanso compensatorio: máximo de días hábiles por anualidad contractual', 5, 'dias_habiles', 'Art. 32 (texto Ley 21.561)', 'Código del Trabajo modificado por Ley 21.561', NULL, '2024-04-26', 'POR_VALIDAR', 'Tope informado en el requerimiento funcional (5 días hábiles por anualidad). Las horas que excedan el tope deben pagarse como extraordinarias.', 'migracion'),
('nl_dc_plazo_1', 'DC_PLAZO_USO_MESES', 1, 'Descanso compensatorio: plazo de utilización', 6, 'meses', 'Art. 32 (texto Ley 21.561)', 'Código del Trabajo modificado por Ley 21.561', NULL, '2024-04-26', 'POR_VALIDAR', 'Valor por confirmar. GPR no extingue horas vencidas: las informa como «no compensadas oportunamente: deben pagarse».', 'migracion'),
('nl_dc_aviso_1', 'DC_ANTICIPACION_DIAS', 1, 'Descanso compensatorio: anticipación mínima de la solicitud', NULL, 'dias', 'Art. 32 (texto Ley 21.561)', 'Código del Trabajo modificado por Ley 21.561', NULL, '2024-04-26', 'POR_VALIDAR', 'Sin valor cargado: GPR no exige anticipación hasta que RR.HH. registre una versión validada con su fuente.', 'migracion');

-- ══ 5. Calendario de días hábiles ═══════════════════════════════════════════════════════════════
CREATE TABLE "cal_feriado" (
  "id"         TEXT PRIMARY KEY,
  "date"       DATE NOT NULL,
  "name"       VARCHAR(150) NOT NULL,
  "scope"      VARCHAR(10) NOT NULL DEFAULT 'NACIONAL' CHECK ("scope" IN ('NACIONAL', 'REGIONAL')),
  "regionCode" VARCHAR(10),
  "legalBasis" VARCHAR(200) NOT NULL,
  "origin"     VARCHAR(25) NOT NULL CHECK ("origin" IN ('REGLA_LEGAL_CALCULADA', 'REGISTRO_MANUAL')),
  "active"     BOOLEAN NOT NULL DEFAULT true,
  "createdBy"  VARCHAR(150),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (("scope" = 'NACIONAL' AND "regionCode" IS NULL) OR ("scope" = 'REGIONAL' AND "regionCode" IS NOT NULL))
);
CREATE UNIQUE INDEX "cal_feriado_dia_uq" ON "cal_feriado" ("date", "scope", COALESCE("regionCode", ''));

CREATE TABLE "cal_anio" (
  "year"        INTEGER PRIMARY KEY,
  "status"      VARCHAR(15) NOT NULL CHECK ("status" IN ('PENDIENTE', 'VALIDADO')),
  "validatedBy" VARCHAR(150),
  "validatedAt" TIMESTAMP(3),
  "notes"       VARCHAR(500)
);

-- Feriados calculados por regla legal (Ley 2.977, Ley 19.668 de traslado a lunes, Ley 20.148, Ley 20.299,
-- Ley 21.357). Quedan PENDIENTES de validación por RR.HH.: feriados extraordinarios (elecciones, leyes
-- especiales) se registran manualmente.
INSERT INTO "cal_feriado" ("id", "date", "name", "legalBasis", "origin", "createdBy") VALUES
('calf_20260101', '2026-01-01', 'Año Nuevo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260403', '2026-04-03', 'Viernes Santo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260404', '2026-04-04', 'Sábado Santo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260501', '2026-05-01', 'Día Nacional del Trabajo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260521', '2026-05-21', 'Día de las Glorias Navales', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260621', '2026-06-21', 'Día Nacional de los Pueblos Indígenas', 'Ley 21.357', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260629', '2026-06-29', 'San Pedro y San Pablo', 'Ley 2.977 y Ley 19.668', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260716', '2026-07-16', 'Día de la Virgen del Carmen', 'Ley 20.148', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260815', '2026-08-15', 'Asunción de la Virgen', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260918', '2026-09-18', 'Independencia Nacional', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20260919', '2026-09-19', 'Día de las Glorias del Ejército', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20261012', '2026-10-12', 'Encuentro de Dos Mundos', 'Ley 19.668', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20261031', '2026-10-31', 'Día de las Iglesias Evangélicas y Protestantes', 'Ley 20.299', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20261101', '2026-11-01', 'Día de Todos los Santos', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20261208', '2026-12-08', 'Inmaculada Concepción', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20261225', '2026-12-25', 'Navidad', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270101', '2027-01-01', 'Año Nuevo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270326', '2027-03-26', 'Viernes Santo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270327', '2027-03-27', 'Sábado Santo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270501', '2027-05-01', 'Día Nacional del Trabajo', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270521', '2027-05-21', 'Día de las Glorias Navales', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270621', '2027-06-21', 'Día Nacional de los Pueblos Indígenas', 'Ley 21.357', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270628', '2027-06-28', 'San Pedro y San Pablo (trasladado al lunes)', 'Ley 2.977 y Ley 19.668', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270716', '2027-07-16', 'Día de la Virgen del Carmen', 'Ley 20.148', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270815', '2027-08-15', 'Asunción de la Virgen', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270918', '2027-09-18', 'Independencia Nacional', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20270919', '2027-09-19', 'Día de las Glorias del Ejército', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20271011', '2027-10-11', 'Encuentro de Dos Mundos (trasladado al lunes)', 'Ley 19.668', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20271031', '2027-10-31', 'Día de las Iglesias Evangélicas y Protestantes', 'Ley 20.299', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20271101', '2027-11-01', 'Día de Todos los Santos', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20271208', '2027-12-08', 'Inmaculada Concepción', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion'),
('calf_20271225', '2027-12-25', 'Navidad', 'Ley 2.977', 'REGLA_LEGAL_CALCULADA', 'migracion');
INSERT INTO "cal_anio" ("year", "status", "notes") VALUES
(2026, 'PENDIENTE', 'Feriados calculados por regla legal; RR.HH. debe validar y agregar feriados extraordinarios'),
(2027, 'PENDIENTE', 'Feriados calculados por regla legal; RR.HH. debe validar y agregar feriados extraordinarios');

-- ══ 6. Catálogo extensible de motivos de ausencia y beneficios ══════════════════════════════════
CREATE TABLE "aus_tipo" (
  "code"                VARCHAR(30) PRIMARY KEY,
  "name"                VARCHAR(120) NOT NULL,
  "description"         VARCHAR(500),
  "legalBasis"          VARCHAR(300) NOT NULL,
  "balanceKind"         VARCHAR(25) NOT NULL CHECK ("balanceKind" IN ('FERIADO', 'FERIADO_ANTICIPADO', 'DESCANSO_COMPENSATORIO', 'DIA_EMPRESA', 'NINGUNO')),
  "countingRule"        VARCHAR(15) NOT NULL CHECK ("countingRule" IN ('HABILES', 'CORRIDOS', 'JORNADAS')),
  "requiresApproval"    BOOLEAN NOT NULL DEFAULT true,
  "payrollImpact"       VARCHAR(15) NOT NULL CHECK ("payrollImpact" IN ('CON_GOCE', 'SIN_GOCE', 'SIN_IMPACTO')),
  "settlementTreatment" VARCHAR(20) NOT NULL CHECK ("settlementTreatment" IN ('COMPENSABLE', 'NO_COMPENSABLE', 'SEGUN_FUNDAMENTO')),
  "portalRequestable"   BOOLEAN NOT NULL DEFAULT false,
  "effectiveFrom"       DATE NOT NULL,
  "effectiveTo"         DATE,
  "active"              BOOLEAN NOT NULL DEFAULT true,
  "version"             INTEGER NOT NULL DEFAULT 1,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "aus_tipo" ("code", "name", "description", "legalBasis", "balanceKind", "countingRule", "payrollImpact", "settlementTreatment", "portalRequestable", "effectiveFrom") VALUES
('FERIADO_LEGAL', 'Vacaciones legales', 'Feriado anual con remuneración íntegra; incluye los días de feriado progresivo de cada anualidad.', 'Código del Trabajo, arts. 67 a 73', 'FERIADO', 'HABILES', 'CON_GOCE', 'COMPENSABLE', true, '2002-01-16'),
('FERIADO_PROGRESIVO', 'Feriado progresivo', 'Día adicional por cada tres nuevos años, después de diez años de trabajo. Se imputa junto con el feriado de la anualidad.', 'Código del Trabajo, art. 68', 'FERIADO', 'HABILES', 'CON_GOCE', 'COMPENSABLE', false, '2002-01-16'),
('FERIADO_ANTICIPADO', 'Vacaciones anticipadas (por acuerdo)', 'Días anticipados del período en curso, de común acuerdo; se descuentan del feriado que se adquiera al cumplir la anualidad.', 'Código del Trabajo, art. 67; acuerdo de las partes', 'FERIADO_ANTICIPADO', 'HABILES', 'CON_GOCE', 'NO_COMPENSABLE', true, '2002-01-16'),
('FERIADO_COLECTIVO', 'Feriado colectivo', 'Cierre de la empresa o sección por un mínimo de quince días hábiles; los días que excedan el derecho se entienden anticipados.', 'Código del Trabajo, art. 76', 'FERIADO', 'HABILES', 'CON_GOCE', 'COMPENSABLE', false, '2002-01-16'),
('DESC_COMPENSATORIO_HE', 'Descanso compensatorio por horas extraordinarias', 'Días adicionales de descanso pactados por escrito en compensación de horas extraordinarias; NO se descuentan del feriado legal.', 'Código del Trabajo, art. 32 (Ley 21.561)', 'DESCANSO_COMPENSATORIO', 'JORNADAS', 'CON_GOCE', 'COMPENSABLE', true, '2024-04-26'),
('DIA_EMPRESA', 'Día libre otorgado por la empresa', 'Beneficio voluntario del empleador; requiere otorgamiento previo registrado con su fundamento.', 'Contrato, reglamento interno o instrumento colectivo', 'DIA_EMPRESA', 'HABILES', 'CON_GOCE', 'SEGUN_FUNDAMENTO', true, '2002-01-16'),
('PERMISO_CON_GOCE', 'Permiso con goce de remuneraciones', 'Permiso autorizado por el empleador sin descuento de remuneraciones ni del feriado.', 'Acuerdo de las partes / normas legales específicas', 'NINGUNO', 'HABILES', 'CON_GOCE', 'NO_COMPENSABLE', true, '2002-01-16'),
('PERMISO_SIN_GOCE', 'Permiso sin goce de remuneraciones', 'Permiso autorizado sin pago de remuneraciones por los días de ausencia.', 'Acuerdo de las partes', 'NINGUNO', 'HABILES', 'SIN_GOCE', 'NO_COMPENSABLE', true, '2002-01-16');

-- ══ 7. Configuración por empresa y circuitos de autorización configurables ═════════════════════
CREATE TABLE "vac_config_empresa" (
  "legalEntityId"  TEXT PRIMARY KEY REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "extremeZone"    BOOLEAN NOT NULL DEFAULT false,
  "art74Applies"   BOOLEAN NOT NULL DEFAULT false,
  "advanceAllowed" BOOLEAN NOT NULL DEFAULT true,
  "minNoticeDays"  INTEGER NOT NULL DEFAULT 0 CHECK ("minNoticeDays" BETWEEN 0 AND 90),
  "updatedBy"      VARCHAR(150),
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "aus_circuito" (
  "id"            TEXT PRIMARY KEY,
  "legalEntityId" TEXT REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "typeCode"      VARCHAR(30) REFERENCES "aus_tipo"("code") ON DELETE RESTRICT,
  "name"          VARCHAR(150) NOT NULL,
  "active"        BOOLEAN NOT NULL DEFAULT true,
  "createdBy"     VARCHAR(150),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "aus_circuito_ambito_uq" ON "aus_circuito" (COALESCE("legalEntityId", ''), COALESCE("typeCode", '')) WHERE "active";
CREATE TABLE "aus_circuito_paso" (
  "id"             TEXT PRIMARY KEY,
  "circuitId"      TEXT NOT NULL REFERENCES "aus_circuito"("id") ON DELETE RESTRICT,
  "stepOrder"      INTEGER NOT NULL CHECK ("stepOrder" > 0),
  "approverType"   VARCHAR(20) NOT NULL CHECK ("approverType" IN ('JEFATURA_DIRECTA', 'PERMISO')),
  "permissionCode" VARCHAR(80),
  "skipIfMissing"  BOOLEAN NOT NULL DEFAULT false,
  "label"          VARCHAR(100) NOT NULL,
  UNIQUE ("circuitId", "stepOrder"),
  CHECK (("approverType" = 'PERMISO') = ("permissionCode" IS NOT NULL))
);
INSERT INTO "aus_circuito" ("id", "legalEntityId", "typeCode", "name", "createdBy") VALUES
('auscir_general', NULL, NULL, 'Circuito general: jefatura directa y RR.HH.', 'migracion');
INSERT INTO "aus_circuito_paso" ("id", "circuitId", "stepOrder", "approverType", "permissionCode", "skipIfMissing", "label") VALUES
('auscirp_general_1', 'auscir_general', 1, 'JEFATURA_DIRECTA', NULL, true, 'Jefatura directa'),
('auscirp_general_2', 'auscir_general', 2, 'PERMISO', 'vacations.review', false, 'Recursos Humanos');

-- ══ 8. Registros de saldo inmutables con doble control (propuesta ≠ aprobación) ════════════════
CREATE TABLE "vac_propuesta" (
  "id"            TEXT PRIMARY KEY,
  "kind"          VARCHAR(30) NOT NULL CHECK ("kind" IN ('SALDO_INICIAL', 'AJUSTE_SALDO', 'RECONOCIMIENTO_ANIOS', 'OTORGAMIENTO_DIA_EMPRESA', 'FERIADO_COLECTIVO')),
  "employeeId"    TEXT REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "payload"       JSONB NOT NULL,
  "reason"        VARCHAR(500) NOT NULL,
  "documentId"    TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "status"        VARCHAR(12) NOT NULL DEFAULT 'PROPUESTA' CHECK ("status" IN ('PROPUESTA', 'APROBADA', 'RECHAZADA')),
  "proposedBy"    VARCHAR(150) NOT NULL,
  "proposedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedBy"     VARCHAR(150),
  "decidedAt"     TIMESTAMP(3),
  "decisionNote"  VARCHAR(500),
  CHECK ("decidedBy" IS NULL OR lower("decidedBy") <> lower("proposedBy")),
  CHECK (("status" = 'PROPUESTA') = ("decidedBy" IS NULL))
);
CREATE OR REPLACE FUNCTION vac_propuesta_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'VAC_SIN_ELIMINACION' USING ERRCODE = 'P0001'; END IF;
  IF OLD."status" <> 'PROPUESTA' THEN RAISE EXCEPTION 'VAC_PROPUESTA_RESUELTA: no admite cambios' USING ERRCODE = 'P0001'; END IF;
  IF NEW."payload" <> OLD."payload" OR NEW."kind" <> OLD."kind" OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
     OR NEW."legalEntityId" <> OLD."legalEntityId" OR NEW."proposedBy" <> OLD."proposedBy" OR NEW."reason" <> OLD."reason" THEN
    RAISE EXCEPTION 'VAC_PROPUESTA_INMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vac_propuesta_control BEFORE UPDATE OR DELETE ON "vac_propuesta" FOR EACH ROW EXECUTE FUNCTION vac_propuesta_control();

CREATE TABLE "vac_movimiento" (
  "id"            TEXT PRIMARY KEY,
  "employeeId"    TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "balanceKind"   VARCHAR(20) NOT NULL CHECK ("balanceKind" IN ('FERIADO', 'DIA_EMPRESA')),
  "kind"          VARCHAR(30) NOT NULL CHECK ("kind" IN ('SALDO_INICIAL', 'AJUSTE_SALDO', 'OTORGAMIENTO_DIA_EMPRESA')),
  "days"          NUMERIC(7, 2) NOT NULL CHECK ("days" <> 0),
  "effectiveDate" DATE NOT NULL,
  "reason"        VARCHAR(500) NOT NULL,
  "proposalId"    TEXT NOT NULL UNIQUE REFERENCES "vac_propuesta"("id") ON DELETE RESTRICT,
  "documentId"    TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "createdBy"     VARCHAR(150) NOT NULL,
  "approvedBy"    VARCHAR(150) NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (lower("createdBy") <> lower("approvedBy"))
);
CREATE INDEX "vac_movimiento_emp_idx" ON "vac_movimiento" ("employeeId", "legalEntityId");
CREATE TRIGGER vac_movimiento_inmutable BEFORE UPDATE OR DELETE ON "vac_movimiento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "vac_reconocimiento" (
  "id"            TEXT PRIMARY KEY,
  "employeeId"    TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "previousYears" NUMERIC(5, 2) NOT NULL CHECK ("previousYears" > 0 AND "previousYears" <= 60),
  "documentId"    TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "proposalId"    TEXT NOT NULL UNIQUE REFERENCES "vac_propuesta"("id") ON DELETE RESTRICT,
  "createdBy"     VARCHAR(150) NOT NULL,
  "approvedBy"    VARCHAR(150) NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (lower("createdBy") <> lower("approvedBy"))
);
CREATE TRIGGER vac_reconocimiento_inmutable BEFORE UPDATE OR DELETE ON "vac_reconocimiento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 9. Solicitudes de ausencia con circuito de autorización ═════════════════════════════════════
CREATE TABLE "aus_solicitud" (
  "id"                   TEXT PRIMARY KEY,
  "number"               VARCHAR(20) NOT NULL UNIQUE,
  "employeeId"           TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"        TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "contractId"           TEXT NOT NULL REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "typeCode"             VARCHAR(30) NOT NULL REFERENCES "aus_tipo"("code") ON DELETE RESTRICT,
  "startDate"            DATE NOT NULL,
  "endDate"              DATE NOT NULL,
  "businessDays"         NUMERIC(6, 2) NOT NULL CHECK ("businessDays" > 0),
  "calendarDays"         INTEGER NOT NULL CHECK ("calendarDays" > 0),
  "balanceBefore"        NUMERIC(7, 2),
  "balanceAfter"         NUMERIC(7, 2),
  "requiresSplitAgreement" BOOLEAN NOT NULL DEFAULT false,
  "status"               VARCHAR(12) NOT NULL CHECK ("status" IN ('ENVIADA', 'OBSERVADA', 'APROBADA', 'RECHAZADA', 'DESISTIDA', 'ANULADA')),
  "circuitId"            TEXT NOT NULL REFERENCES "aus_circuito"("id") ON DELETE RESTRICT,
  "currentStep"          INTEGER,
  "comment"              VARCHAR(500),
  "channel"              VARCHAR(10) NOT NULL CHECK ("channel" IN ('PORTAL', 'ADMIN')),
  "requestedByUserId"    TEXT REFERENCES "User"("id") ON DELETE RESTRICT,
  "requestedByEmail"     VARCHAR(255) NOT NULL,
  "calendarSnapshot"     JSONB NOT NULL,
  "imputation"           JSONB,
  "documentId"           TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "resolutionDocumentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "idempotencyKey"       VARCHAR(80) UNIQUE,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt"           TIMESTAMP(3),
  "updatedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("endDate" >= "startDate"),
  -- Sin duplicación: dos solicitudes vivas del mismo colaborador no pueden superponerse.
  CONSTRAINT "aus_solicitud_sin_superposicion" EXCLUDE USING gist (
    "employeeId" WITH =, daterange("startDate", "endDate", '[]') WITH &&
  ) WHERE ("status" IN ('ENVIADA', 'OBSERVADA', 'APROBADA'))
);
CREATE INDEX "aus_solicitud_emp_idx" ON "aus_solicitud" ("employeeId", "status");

-- Sin modificaciones silenciosas: los datos de la solicitud no cambian; solo avanza su estado por
-- transiciones válidas (cada una queda registrada en aus_solicitud_paso) y se adjuntan documentos.
CREATE OR REPLACE FUNCTION aus_solicitud_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'AUS_SIN_ELIMINACION: una solicitud no se elimina' USING ERRCODE = 'P0001'; END IF;
  IF NEW."number" <> OLD."number" OR NEW."employeeId" <> OLD."employeeId" OR NEW."legalEntityId" <> OLD."legalEntityId"
     OR NEW."contractId" <> OLD."contractId" OR NEW."typeCode" <> OLD."typeCode" OR NEW."startDate" <> OLD."startDate"
     OR NEW."endDate" <> OLD."endDate" OR NEW."businessDays" <> OLD."businessDays" OR NEW."calendarDays" <> OLD."calendarDays"
     OR NEW."balanceBefore" IS DISTINCT FROM OLD."balanceBefore" OR NEW."balanceAfter" IS DISTINCT FROM OLD."balanceAfter"
     OR NEW."requestedByEmail" <> OLD."requestedByEmail" OR NEW."createdAt" <> OLD."createdAt" OR NEW."circuitId" <> OLD."circuitId"
     OR NEW."calendarSnapshot" <> OLD."calendarSnapshot"
     OR (OLD."documentId" IS NOT NULL AND NEW."documentId" IS DISTINCT FROM OLD."documentId")
     OR (OLD."resolutionDocumentId" IS NOT NULL AND NEW."resolutionDocumentId" IS DISTINCT FROM OLD."resolutionDocumentId")
     OR (OLD."imputation" IS NOT NULL AND NEW."imputation" IS DISTINCT FROM OLD."imputation") THEN
    RAISE EXCEPTION 'AUS_SOLICITUD_INMUTABLE: los datos de la solicitud no se modifican' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'ENVIADA' AND NEW."status" IN ('OBSERVADA', 'APROBADA', 'RECHAZADA', 'DESISTIDA'))
    OR (OLD."status" = 'OBSERVADA' AND NEW."status" IN ('ENVIADA', 'RECHAZADA', 'DESISTIDA'))
    OR (OLD."status" = 'APROBADA' AND NEW."status" = 'ANULADA')) THEN
    RAISE EXCEPTION 'AUS_TRANSICION_INVALIDA: % -> %', OLD."status", NEW."status" USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
CREATE TRIGGER aus_solicitud_control BEFORE UPDATE OR DELETE ON "aus_solicitud" FOR EACH ROW EXECUTE FUNCTION aus_solicitud_control();

CREATE TABLE "aus_solicitud_paso" (
  "id"              TEXT PRIMARY KEY,
  "requestId"       TEXT NOT NULL REFERENCES "aus_solicitud"("id") ON DELETE RESTRICT,
  "stepOrder"       INTEGER,
  "stepLabel"       VARCHAR(100),
  "action"          VARCHAR(15) NOT NULL CHECK ("action" IN ('ENVIO', 'APROBACION', 'RECHAZO', 'OBSERVACION', 'RESPUESTA', 'DESISTIMIENTO', 'ANULACION', 'OMITIDO')),
  "comment"         VARCHAR(1000),
  "actorUserId"     TEXT,
  "actorEmail"      VARCHAR(255) NOT NULL,
  "actorEmployeeId" TEXT,
  "channel"         VARCHAR(10) NOT NULL CHECK ("channel" IN ('PORTAL', 'ADMIN', 'SISTEMA')),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("action" NOT IN ('RECHAZO', 'OBSERVACION', 'ANULACION') OR length(trim(coalesce("comment", ''))) >= 5)
);
CREATE INDEX "aus_solicitud_paso_req_idx" ON "aus_solicitud_paso" ("requestId", "createdAt");
CREATE TRIGGER aus_solicitud_paso_inmutable BEFORE UPDATE OR DELETE ON "aus_solicitud_paso" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 10. Descansos compensatorios por horas extraordinarias (control independiente del feriado) ══
CREATE TABLE "dc_pacto" (
  "id"                TEXT PRIMARY KEY,
  "employeeId"        TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"     TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "contractId"        TEXT NOT NULL REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "agreedAt"          DATE NOT NULL,
  "validFrom"         DATE NOT NULL,
  "validTo"           DATE,
  "documentId"        TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "status"            VARCHAR(10) NOT NULL DEFAULT 'VIGENTE' CHECK ("status" IN ('VIGENTE', 'TERMINADO')),
  "createdBy"         VARCHAR(150) NOT NULL,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "terminatedAt"      TIMESTAMP(3),
  "terminatedBy"      VARCHAR(150),
  "terminationReason" VARCHAR(500),
  CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
  CONSTRAINT "dc_pacto_sin_superposicion" EXCLUDE USING gist (
    "contractId" WITH =, daterange("validFrom", COALESCE("validTo", 'infinity'::date), '[]') WITH &&
  ) WHERE ("status" = 'VIGENTE')
);
CREATE OR REPLACE FUNCTION dc_pacto_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'DC_SIN_ELIMINACION' USING ERRCODE = 'P0001'; END IF;
  IF OLD."status" = 'TERMINADO' OR NEW."employeeId" <> OLD."employeeId" OR NEW."contractId" <> OLD."contractId"
     OR NEW."agreedAt" <> OLD."agreedAt" OR NEW."validFrom" <> OLD."validFrom" OR NEW."documentId" <> OLD."documentId" THEN
    RAISE EXCEPTION 'DC_PACTO_INMUTABLE: solo puede terminarse con motivo' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dc_pacto_control BEFORE UPDATE OR DELETE ON "dc_pacto" FOR EACH ROW EXECUTE FUNCTION dc_pacto_control();

CREATE TABLE "dc_credito" (
  "id"              TEXT PRIMARY KEY,
  "employeeId"      TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "contractId"      TEXT NOT NULL REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "pactId"          TEXT NOT NULL REFERENCES "dc_pacto"("id") ON DELETE RESTRICT,
  -- Una hora extraordinaria se compensa una sola vez (prevención de doble compensación).
  "workRequestId"   TEXT NOT NULL UNIQUE REFERENCES "WorkRequest"("id") ON DELETE RESTRICT,
  "workDate"        DATE NOT NULL,
  "overtimeMinutes" INTEGER NOT NULL CHECK ("overtimeMinutes" > 0),
  "restMinutes"     INTEGER NOT NULL CHECK ("restMinutes" > 0),
  "dailyMinutes"    INTEGER NOT NULL CHECK ("dailyMinutes" > 0),
  "annualityStart"  DATE NOT NULL,
  "expiresAt"       DATE,
  "normVersions"    JSONB NOT NULL,
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "dc_credito_emp_idx" ON "dc_credito" ("employeeId", "contractId");
CREATE TRIGGER dc_credito_inmutable BEFORE UPDATE OR DELETE ON "dc_credito" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- Prevención del doble pago: una hora compensada con descanso no pasa a Nómina, y una hora ya
-- traspasada a Nómina no se compensa con descanso (validado también en el servidor).
CREATE OR REPLACE FUNCTION dc_credito_sin_pago() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "WorkRequest" w WHERE w."id" = NEW."workRequestId" AND w."payrollInputId" IS NOT NULL) THEN
    RAISE EXCEPTION 'DC_DOBLE_COMPENSACION: la hora extraordinaria ya fue traspasada a Nómina' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dc_credito_sin_pago BEFORE INSERT ON "dc_credito" FOR EACH ROW EXECUTE FUNCTION dc_credito_sin_pago();

CREATE OR REPLACE FUNCTION work_request_sin_doble_compensacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."payrollInputId" IS NOT NULL AND OLD."payrollInputId" IS NULL
     AND EXISTS (SELECT 1 FROM "dc_credito" c WHERE c."workRequestId" = NEW."id") THEN
    RAISE EXCEPTION 'DC_DOBLE_COMPENSACION: la hora extraordinaria ya fue compensada con descanso' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_request_sin_doble_compensacion BEFORE UPDATE OF "payrollInputId" ON "WorkRequest" FOR EACH ROW EXECUTE FUNCTION work_request_sin_doble_compensacion();

-- ══ 11. Certificados laborales ═════════════════════════════════════════════════════════════════
CREATE TABLE "cert_tipo" (
  "code"            VARCHAR(20) PRIMARY KEY,
  "name"            VARCHAR(150) NOT NULL,
  "description"     VARCHAR(500),
  "generator"       VARCHAR(20) NOT NULL CHECK ("generator" IN ('ANTIGUEDAD', 'RENTAS', 'CAPACITACION')),
  "titleText"       VARCHAR(150) NOT NULL,
  "purposeText"     VARCHAR(500),
  "signaturePolicy" VARCHAR(15) NOT NULL DEFAULT 'NO_REQUIERE' CHECK ("signaturePolicy" IN ('NO_REQUIERE', 'OPCIONAL', 'OBLIGATORIA')),
  "portalVisible"   BOOLEAN NOT NULL DEFAULT true,
  "active"          BOOLEAN NOT NULL DEFAULT true,
  "version"         INTEGER NOT NULL DEFAULT 1,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "cert_tipo" ("code", "name", "description", "generator", "titleText", "purposeText") VALUES
('CERT-01', 'Certificado de antigüedad laboral', 'Fecha de ingreso y antigüedad a la fecha de emisión, según los contratos registrados.', 'ANTIGUEDAD', 'CERTIFICADO DE ANTIGÜEDAD LABORAL', 'Se extiende a solicitud del interesado para los fines que estime convenientes.'),
('CERT-02', 'Certificado de rentas', 'Rentas registradas en liquidaciones cerradas del período seleccionado.', 'RENTAS', 'CERTIFICADO DE RENTAS', 'Se extiende a solicitud del interesado para los fines que estime convenientes.'),
('CERT-03', 'Certificado de capacitación', 'Cursos y actividades de capacitación registrados en GPR.', 'CAPACITACION', 'CERTIFICADO DE CAPACITACIÓN', 'Se extiende a solicitud del interesado para los fines que estime convenientes.');

CREATE TABLE "cert_emitido" (
  "id"               TEXT PRIMARY KEY,
  "number"           VARCHAR(20) NOT NULL UNIQUE,
  "typeCode"         VARCHAR(20) NOT NULL REFERENCES "cert_tipo"("code") ON DELETE RESTRICT,
  "typeVersion"      INTEGER NOT NULL,
  "employeeId"       TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"    TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "issuedAt"         TIMESTAMP(3) NOT NULL,
  "issuedByUserId"   TEXT,
  "issuedByEmail"    VARCHAR(255) NOT NULL,
  "channel"          VARCHAR(10) NOT NULL CHECK ("channel" IN ('PORTAL', 'ADMIN')),
  "params"           JSONB NOT NULL,
  "documentId"       TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "versionId"        TEXT NOT NULL REFERENCES "gd_version"("id") ON DELETE RESTRICT,
  "sha256"           CHAR(64) NOT NULL,
  "verificationCode" VARCHAR(24) NOT NULL UNIQUE,
  "status"           VARCHAR(10) NOT NULL CHECK ("status" IN ('EMITIDO', 'ANULADO')),
  "annulledAt"       TIMESTAMP(3),
  "annulledBy"       VARCHAR(150),
  "annulReason"      VARCHAR(500)
);
CREATE INDEX "cert_emitido_emp_idx" ON "cert_emitido" ("employeeId", "issuedAt");
CREATE OR REPLACE FUNCTION cert_emitido_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'CERT_SIN_ELIMINACION: use anulación con motivo' USING ERRCODE = 'P0001'; END IF;
  IF OLD."status" = 'ANULADO' OR NEW."status" <> 'ANULADO' OR NEW."number" <> OLD."number" OR NEW."sha256" <> OLD."sha256"
     OR NEW."documentId" <> OLD."documentId" OR NEW."versionId" <> OLD."versionId" OR NEW."verificationCode" <> OLD."verificationCode"
     OR NEW."params" <> OLD."params" OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."employeeId" <> OLD."employeeId"
     OR length(trim(coalesce(NEW."annulReason", ''))) < 5 THEN
    RAISE EXCEPTION 'CERT_INMUTABLE: un certificado emitido solo puede anularse con motivo' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cert_emitido_control BEFORE UPDATE OR DELETE ON "cert_emitido" FOR EACH ROW EXECUTE FUNCTION cert_emitido_control();

-- ══ 12. Valorización estimada del feriado y Agente Auditor (registros de solo lectura) ═════════
CREATE TABLE "vac_valorizacion" (
  "id"              TEXT PRIMARY KEY,
  "employeeId"      TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "terminationDate" DATE NOT NULL,
  "kind"            VARCHAR(12) NOT NULL CHECK ("kind" IN ('ESTIMADA')),
  "result"          JSONB NOT NULL,
  "sha256"          CHAR(64) NOT NULL,
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER vac_valorizacion_inmutable BEFORE UPDATE OR DELETE ON "vac_valorizacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "col_auditor_ejecucion" (
  "id"            TEXT PRIMARY KEY,
  "ranAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ranBy"         VARCHAR(150) NOT NULL,
  "legalEntityId" TEXT,
  "findingsCount" INTEGER NOT NULL,
  "findings"      JSONB NOT NULL,
  "sha256"        CHAR(64) NOT NULL
);
CREATE TRIGGER col_auditor_ejecucion_inmutable BEFORE UPDATE OR DELETE ON "col_auditor_ejecucion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- ══ 13. Categorías documentales del portal (Gestión Documental existente) ═════════════════════
INSERT INTO "gd_categoria" ("id", "code", "name", "description", "documentKind", "isOfficial", "signaturePolicy", "allowUpload", "sensitive", "active", "createdBy", "createdAt", "updatedAt") VALUES
('gdcat_solicitud_ausencia', 'SOLICITUD_AUSENCIA', 'Solicitud de feriado, descanso o permiso', 'Comprobante electrónico de la solicitud presentada por el trabajador', 'SOLICITUD', true, 'NO_REQUIERE', false, false, true, 'migracion', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_resolucion_ausencia', 'RESOLUCION_AUSENCIA', 'Resolución de solicitud de ausencia', 'Aprobación, rechazo fundado o anulación, con la cadena de autorizaciones', 'RESOLUCION', true, 'NO_REQUIERE', false, false, true, 'migracion', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_certificado_laboral', 'CERTIFICADO_LABORAL', 'Certificado laboral', 'Certificados autogenerados por GPR con código de verificación', 'CERTIFICADO', true, 'NO_REQUIERE', false, false, true, 'migracion', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_pacto_compensacion', 'PACTO_COMPENSACION_HE', 'Pacto de compensación de horas extraordinarias', 'Pacto escrito de compensación de horas extraordinarias con días adicionales de descanso (art. 32)', 'PACTO', true, 'OPCIONAL', true, false, true, 'migracion', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_antecedente_antiguedad', 'ANTECEDENTE_ANTIGUEDAD', 'Antecedente de antigüedad con empleadores anteriores', 'Certificados de cotizaciones u otros antecedentes para el feriado progresivo (art. 68)', 'ANTECEDENTE', true, 'NO_REQUIERE', true, false, true, 'migracion', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- ══ 14. Permisos y roles (segregación de funciones) ════════════════════════════════════════════
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_vac_view', 'vacations.view', 'Consultar feriados, descansos y solicitudes', 'VACATIONS', 'Saldos, anualidades, solicitudes y su historial', CURRENT_TIMESTAMP),
('perm_vac_review', 'vacations.review', 'Resolver solicitudes de ausencia (RR.HH.)', 'VACATIONS', 'Aprobar, observar o rechazar con fundamento; anular aprobadas antes de su inicio', CURRENT_TIMESTAMP),
('perm_vac_manage', 'vacations.manage', 'Administrar feriados y descansos', 'VACATIONS', 'Calendario, configuración, circuitos, pactos de compensación y propuestas de ajuste', CURRENT_TIMESTAMP),
('perm_vac_adjust', 'vacations.adjust.approve', 'Aprobar ajustes de saldo y reconocimientos', 'VACATIONS', 'Segundo control: aprueba propuestas creadas por otro usuario', CURRENT_TIMESTAMP),
('perm_vac_valuation', 'vacations.valuation', 'Valorizar feriado al término del contrato', 'VACATIONS', 'Cálculo estimado interno (no es el finiquito definitivo)', CURRENT_TIMESTAMP),
('perm_cert_manage', 'certificates.manage', 'Administrar certificados laborales', 'CERTIFICATES', 'Emitir para un colaborador, consultar el historial y anular con motivo', CURRENT_TIMESTAMP),
('perm_portal_audit', 'portal.audit', 'Agente Auditor del portal', 'VACATIONS', 'Ejecuta controles y documenta inconsistencias (no modifica saldos ni aprueba)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_vac_approver', 'LEAVE_APPROVER', 'Aprobador de ausencias (RR.HH.)', 'Resuelve solicitudes de feriado, descansos y permisos', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_vac_admin', 'LEAVE_ADMIN', 'Administrador de feriados y descansos', 'Calendario, configuración, pactos y propuestas de ajuste (no las aprueba)', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_vac_controller', 'LEAVE_CONTROLLER', 'Contralor de saldos', 'Aprueba ajustes y reconocimientos propuestos por otro usuario', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_portal_auditor', 'PORTAL_AUDITOR', 'Agente Auditor', 'Ejecuta y consulta controles; solo lectura', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code = 'LEAVE_APPROVER' AND p.code IN ('vacations.view', 'vacations.review'))
   OR (r.code = 'LEAVE_ADMIN' AND p.code IN ('vacations.view', 'vacations.manage', 'certificates.manage', 'vacations.valuation'))
   OR (r.code = 'LEAVE_CONTROLLER' AND p.code IN ('vacations.view', 'vacations.adjust.approve'))
   OR (r.code = 'PORTAL_AUDITOR' AND p.code IN ('vacations.view', 'portal.audit'))
   OR (r.code = 'SYSTEM_ADMIN' AND (p.code LIKE 'vacations.%' OR p.code LIKE 'certificates.%' OR p.code = 'portal.audit'))
ON CONFLICT DO NOTHING;
