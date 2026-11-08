-- Lotes bancarios parametrizables con doble aprobación, evidencia y conciliación.
-- No crea pagos, no asigna permisos a ningún rol y no modifica datos existentes.

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_bank_view', 'payroll.bank.view', 'Consultar lotes bancarios', 'PAYROLL', 'Consulta con datos bancarios enmascarados', CURRENT_TIMESTAMP),
('perm_bank_sensitive', 'payroll.bank.sensitive', 'Ver datos bancarios completos', 'PAYROLL', 'Número de cuenta completo en lotes', CURRENT_TIMESTAMP),
('perm_bank_format', 'payroll.bank.format.manage', 'Mantener formatos bancarios', 'PAYROLL', 'Crear y editar borradores de formato', CURRENT_TIMESTAMP),
('perm_bank_format_pub', 'payroll.bank.format.publish', 'Publicar formatos bancarios', 'PAYROLL', 'Publicar una versión de formato creada por otra persona', CURRENT_TIMESTAMP),
('perm_bank_generate', 'payroll.bank.generate', 'Generar lotes bancarios', 'PAYROLL', 'Generar lotes y reintentos de pagos rechazados', CURRENT_TIMESTAMP),
('perm_bank_review', 'payroll.bank.review', 'Revisar lotes bancarios (nivel 1)', 'PAYROLL', 'Primer nivel de aprobación de lotes', CURRENT_TIMESTAMP),
('perm_bank_approve', 'payroll.bank.approve', 'Aprobar lotes bancarios (nivel 2)', 'PAYROLL', 'Segundo nivel de aprobación de lotes', CURRENT_TIMESTAMP),
('perm_bank_download', 'payroll.bank.download', 'Descargar archivos bancarios', 'PAYROLL', 'Generar y descargar el archivo de un lote aprobado', CURRENT_TIMESTAMP),
('perm_bank_reconcile', 'payroll.bank.reconcile', 'Conciliar lotes bancarios', 'PAYROLL', 'Registrar evidencia y respuesta del banco', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

-- Aprobaciones de dos niveles, comunes a lotes, pagos extraordinarios y declaraciones. Inmutables.
CREATE TABLE "aprobacion_dos_niveles" (
  "id"          TEXT PRIMARY KEY,
  "subjectType" VARCHAR(20) NOT NULL CHECK ("subjectType" IN ('LOTE_BANCO','PAGO_EXTRA','DECLARACION')),
  "subjectId"   TEXT NOT NULL,
  "cycle"       INTEGER NOT NULL DEFAULT 1,
  "level"       INTEGER NOT NULL CHECK ("level" IN (1, 2)),
  "decision"    VARCHAR(12) NOT NULL CHECK ("decision" IN ('APROBADA','RECHAZADA')),
  "comment"     VARCHAR(500),
  "userId"      TEXT NOT NULL,
  "userEmail"   VARCHAR(150) NOT NULL,
  "decidedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "aprobacion_nivel_uq" UNIQUE ("subjectType", "subjectId", "cycle", "level"),
  CONSTRAINT "aprobacion_usuario_uq" UNIQUE ("subjectType", "subjectId", "cycle", "userId")
);
CREATE TRIGGER aprobacion_dos_niveles_inmutable BEFORE UPDATE OR DELETE ON "aprobacion_dos_niveles" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "banco_formato" (
  "id"          TEXT PRIMARY KEY,
  "code"        VARCHAR(40) NOT NULL UNIQUE,
  "name"        VARCHAR(150) NOT NULL,
  "payerBankId" TEXT NOT NULL REFERENCES "Bank"("id") ON DELETE RESTRICT,
  "createdBy"   VARCHAR(150) NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "banco_formato_version" (
  "id"              TEXT PRIMARY KEY,
  "formatId"        TEXT NOT NULL REFERENCES "banco_formato"("id") ON DELETE RESTRICT,
  "version"         INTEGER NOT NULL,
  "status"          VARCHAR(10) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','VIGENTE','RETIRADA')),
  "spec"            JSONB NOT NULL,
  "technicalSource" VARCHAR(300),
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedBy"     VARCHAR(150),
  "publishedAt"     TIMESTAMP(3),
  CONSTRAINT "banco_formato_version_uq" UNIQUE ("formatId", "version"),
  CONSTRAINT "banco_formato_fuente_ck" CHECK ("status" = 'BORRADOR' OR ("technicalSource" IS NOT NULL AND "publishedBy" IS NOT NULL AND "publishedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "banco_formato_una_vigente_uq" ON "banco_formato_version" ("formatId") WHERE "status" = 'VIGENTE';

-- Una versión publicada no cambia: solo puede retirarse.
CREATE FUNCTION banco_formato_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'BORRADOR' THEN RAISE EXCEPTION 'BANK_GUARD: una versión publicada de formato no se elimina'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'BORRADOR' THEN RETURN NEW; END IF;
  IF OLD."status" = 'VIGENTE' AND NEW."status" = 'RETIRADA' AND (NEW."spec", NEW."technicalSource", NEW."version", NEW."formatId") IS NOT DISTINCT FROM (OLD."spec", OLD."technicalSource", OLD."version", OLD."formatId") THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'BANK_GUARD: una versión publicada de formato es inmutable';
END $$;
CREATE TRIGGER banco_formato_version_guard BEFORE UPDATE OR DELETE ON "banco_formato_version" FOR EACH ROW EXECUTE FUNCTION banco_formato_version_guard();

CREATE TABLE "banco_lote" (
  "id"              TEXT PRIMARY KEY,
  "number"          SERIAL UNIQUE,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "payerBankId"     TEXT NOT NULL REFERENCES "Bank"("id") ON DELETE RESTRICT,
  "formatVersionId" TEXT NOT NULL REFERENCES "banco_formato_version"("id") ON DELETE RESTRICT,
  "sourceType"      VARCHAR(15) NOT NULL CHECK ("sourceType" IN ('NOMINA','CORRECCION','EXTRAORDINARIO','HONORARIOS')),
  "sourceId"        TEXT NOT NULL,
  "paymentDate"     DATE NOT NULL,
  "status"          VARCHAR(20) NOT NULL DEFAULT 'BORRADOR',
  "cycle"           INTEGER NOT NULL DEFAULT 1,
  "retryOfBatchId"  TEXT REFERENCES "banco_lote"("id") ON DELETE RESTRICT,
  "totalAmount"     DECIMAL(18,2) NOT NULL CHECK ("totalAmount" > 0),
  "transferCount"   INTEGER NOT NULL CHECK ("transferCount" > 0),
  "excluded"        JSONB,
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "fileName"        VARCHAR(200),
  "fileHash"        CHAR(64),
  "fileContent"     BYTEA,
  "fileGeneratedAt" TIMESTAMP(3),
  "fileGeneratedBy" VARCHAR(150),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "banco_lote_estado_ck" CHECK ("status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADO','ARCHIVO_GENERADO','CARGADO','EN_BANCO','CONCILIADO','RECHAZADO','ANULADO'))
);
CREATE INDEX "banco_lote_estado_idx" ON "banco_lote" ("status", "createdAt");
CREATE UNIQUE INDEX "banco_lote_uno_activo_uq" ON "banco_lote" ("legalEntityId", "payerBankId", "sourceType", "sourceId", "paymentDate") WHERE "retryOfBatchId" IS NULL AND "status" NOT IN ('RECHAZADO','ANULADO');

CREATE FUNCTION banco_lote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'BANK_GUARD: los lotes bancarios no se eliminan'; END IF;
  IF (NEW."legalEntityId", NEW."payerBankId", NEW."formatVersionId", NEW."sourceType", NEW."sourceId", NEW."paymentDate", NEW."totalAmount", NEW."transferCount") IS DISTINCT FROM (OLD."legalEntityId", OLD."payerBankId", OLD."formatVersionId", OLD."sourceType", OLD."sourceId", OLD."paymentDate", OLD."totalAmount", OLD."transferCount") THEN
    RAISE EXCEPTION 'BANK_GUARD: la identidad y los totales de un lote no se modifican';
  END IF;
  IF OLD."fileHash" IS NOT NULL AND (NEW."fileHash", NEW."fileContent", NEW."fileName") IS DISTINCT FROM (OLD."fileHash", OLD."fileContent", OLD."fileName") THEN
    RAISE EXCEPTION 'BANK_GUARD: el archivo emitido no se modifica';
  END IF;
  IF NEW."fileHash" IS NOT NULL AND OLD."fileHash" IS NULL AND NEW."status" <> 'ARCHIVO_GENERADO' THEN
    RAISE EXCEPTION 'BANK_GUARD: el archivo solo se genera tras las aprobaciones';
  END IF;
  IF NEW."status" = OLD."status" THEN
    IF OLD."status" IN ('CONCILIADO','RECHAZADO','ANULADO') THEN RAISE EXCEPTION 'BANK_GUARD: un lote terminado no se modifica'; END IF;
    RETURN NEW;
  END IF;
  ok := (OLD."status", NEW."status") IN (
    ('BORRADOR','PENDIENTE_N1'), ('BORRADOR','ANULADO'),
    ('PENDIENTE_N1','PENDIENTE_N2'), ('PENDIENTE_N1','RECHAZADO'), ('PENDIENTE_N1','ANULADO'),
    ('PENDIENTE_N2','APROBADO'), ('PENDIENTE_N2','RECHAZADO'), ('PENDIENTE_N2','ANULADO'),
    ('APROBADO','ARCHIVO_GENERADO'), ('APROBADO','ANULADO'),
    ('ARCHIVO_GENERADO','CARGADO'), ('ARCHIVO_GENERADO','ANULADO'),
    ('CARGADO','EN_BANCO'), ('CARGADO','CONCILIADO'), ('EN_BANCO','CONCILIADO'));
  IF NOT ok THEN RAISE EXCEPTION 'BANK_GUARD: transición de lote no permitida de % a %', OLD."status", NEW."status"; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER banco_lote_guard BEFORE UPDATE OR DELETE ON "banco_lote" FOR EACH ROW EXECUTE FUNCTION banco_lote_guard();

CREATE TABLE "banco_transferencia" (
  "id"              TEXT PRIMARY KEY,
  "batchId"         TEXT NOT NULL REFERENCES "banco_lote"("id") ON DELETE RESTRICT,
  "employeeId"      TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "sourceKey"       VARCHAR(220) NOT NULL,
  "payrollResultId" TEXT REFERENCES "PayrollResult"("id") ON DELETE RESTRICT,
  "retryOfId"       TEXT UNIQUE REFERENCES "banco_transferencia"("id") ON DELETE RESTRICT,
  "amount"          DECIMAL(18,2) NOT NULL CHECK ("amount" > 0),
  "bankAccountId"   TEXT NOT NULL,
  "bankId"          TEXT NOT NULL,
  "bankCode"        VARCHAR(20) NOT NULL,
  "accountTypeCode" VARCHAR(30) NOT NULL,
  "accountNumber"   VARCHAR(30) NOT NULL,
  "holderName"      VARCHAR(150) NOT NULL,
  "holderRut"       VARCHAR(12) NOT NULL,
  "status"          VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("status" IN ('PENDIENTE','EN_ARCHIVO','CARGADA','ACEPTADA','RECHAZADA','EJECUTADA','DEVUELTA','CONCILIADA','DISCREPANCIA','ANULADA')),
  "confirmedAmount" DECIMAL(18,2),
  "bankReference"   VARCHAR(100),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "banco_transferencia_lote_idx" ON "banco_transferencia" ("batchId", "status");
-- Un origen (liquidación o beneficiario) tiene a lo más UNA transferencia viva: nunca se paga dos veces.
CREATE UNIQUE INDEX "banco_transferencia_una_viva_uq" ON "banco_transferencia" ("sourceKey") WHERE "status" NOT IN ('RECHAZADA','DEVUELTA','ANULADA');

CREATE FUNCTION banco_transferencia_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "PayrollResult"%ROWTYPE; ok BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'BANK_GUARD: las transferencias no se eliminan'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."payrollResultId" IS NOT NULL THEN
      SELECT * INTO r FROM "PayrollResult" WHERE "id" = NEW."payrollResultId";
      IF NOT r."isCurrent" OR r."status" NOT IN ('CALCULATED','FINAL') OR r."employeeId" <> NEW."employeeId" OR r."isBlocked" THEN RAISE EXCEPTION 'BANK_GUARD: la transferencia debe referir a una liquidación vigente del colaborador'; END IF;
      IF NEW."amount" <> r."netAmount" THEN RAISE EXCEPTION 'BANK_GUARD: el monto (%) difiere del líquido autorizado (%)', NEW."amount", r."netAmount"; END IF;
      IF EXISTS (SELECT 1 FROM "PaymentInstruction" i WHERE i."payrollResultId" = NEW."payrollResultId" AND i."status" <> 'REJECTED') THEN RAISE EXCEPTION 'BANK_GUARD: la liquidación ya tiene una instrucción de pago en el flujo anterior'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."batchId", NEW."employeeId", NEW."sourceKey", NEW."payrollResultId", NEW."retryOfId", NEW."amount", NEW."bankAccountId", NEW."bankId", NEW."bankCode", NEW."accountTypeCode", NEW."accountNumber", NEW."holderName", NEW."holderRut")
     IS DISTINCT FROM (OLD."batchId", OLD."employeeId", OLD."sourceKey", OLD."payrollResultId", OLD."retryOfId", OLD."amount", OLD."bankAccountId", OLD."bankId", OLD."bankCode", OLD."accountTypeCode", OLD."accountNumber", OLD."holderName", OLD."holderRut") THEN
    RAISE EXCEPTION 'BANK_GUARD: el monto y la cuenta de una transferencia no se modifican';
  END IF;
  IF NEW."status" = OLD."status" THEN RETURN NEW; END IF;
  ok := (OLD."status", NEW."status") IN (
    ('PENDIENTE','EN_ARCHIVO'), ('PENDIENTE','ANULADA'), ('EN_ARCHIVO','CARGADA'), ('EN_ARCHIVO','ANULADA'),
    ('CARGADA','ACEPTADA'), ('CARGADA','RECHAZADA'), ('CARGADA','EJECUTADA'), ('CARGADA','DISCREPANCIA'),
    ('ACEPTADA','RECHAZADA'), ('ACEPTADA','EJECUTADA'), ('ACEPTADA','DISCREPANCIA'),
    ('EJECUTADA','DEVUELTA'), ('EJECUTADA','CONCILIADA'), ('CONCILIADA','DEVUELTA'));
  IF NOT ok THEN RAISE EXCEPTION 'BANK_GUARD: transición de transferencia no permitida de % a %', OLD."status", NEW."status"; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER banco_transferencia_guard BEFORE INSERT OR UPDATE OR DELETE ON "banco_transferencia" FOR EACH ROW EXECUTE FUNCTION banco_transferencia_guard();

-- El flujo anterior tampoco puede pagar lo que ya está en un lote bancario vivo.
CREATE FUNCTION payment_instruction_no_doble_lote() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "banco_transferencia" t WHERE t."payrollResultId" = NEW."payrollResultId" AND t."status" NOT IN ('RECHAZADA','DEVUELTA','ANULADA')) THEN
    RAISE EXCEPTION 'BANK_GUARD: la liquidación ya está en un lote bancario';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_instruction_no_doble_lote BEFORE INSERT ON "PaymentInstruction" FOR EACH ROW EXECUTE FUNCTION payment_instruction_no_doble_lote();

CREATE TABLE "banco_evento" (
  "id"          TEXT PRIMARY KEY,
  "batchId"     TEXT NOT NULL REFERENCES "banco_lote"("id") ON DELETE RESTRICT,
  "transferId"  TEXT REFERENCES "banco_transferencia"("id") ON DELETE RESTRICT,
  "kind"        VARCHAR(30) NOT NULL,
  "evidence"    VARCHAR(300),
  "detail"      JSONB,
  "performedBy" VARCHAR(150) NOT NULL,
  "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "banco_evento_lote_idx" ON "banco_evento" ("batchId", "performedAt");
CREATE TRIGGER banco_evento_inmutable BEFORE UPDATE OR DELETE ON "banco_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
