-- FIN-01: Desvinculaciones y Finiquitos. Migración aditiva. Toda regla nace POR_VALIDAR y todo régimen
-- inactivo: no permite cálculos definitivos hasta su validación jurídica. No asigna permisos a ningún rol.

CREATE TABLE "fin_regla" (
  "id" TEXT PRIMARY KEY, "code" VARCHAR(40) NOT NULL, "version" INTEGER NOT NULL DEFAULT 1, "regime" VARCHAR(30) NOT NULL, "category" VARCHAR(12) NOT NULL CHECK ("category" IN ('CAUSAL','PRESTACION','PLAZO','EXCEPCION')),
  "title" VARCHAR(200) NOT NULL, "article" VARCHAR(200) NOT NULL, "source" VARCHAR(300) NOT NULL, "effectiveFrom" DATE NOT NULL, "effectiveTo" DATE, "params" JSONB NOT NULL DEFAULT '{}',
  "status" VARCHAR(12) NOT NULL DEFAULT 'POR_VALIDAR' CHECK ("status" IN ('POR_VALIDAR','VALIDADA','DEROGADA')), "notes" VARCHAR(500), "validatedBy" VARCHAR(150), "validatedByUserId" TEXT, "validatedAt" TIMESTAMP(3), "evidence" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fin_regla_uq" UNIQUE ("code","version"),
  CONSTRAINT "fin_regla_validada" CHECK ("status" <> 'VALIDADA' OR ("validatedByUserId" IS NOT NULL AND "evidence" IS NOT NULL))
);
CREATE TABLE "fin_regimen" ("regime" VARCHAR(30) PRIMARY KEY, "active" BOOLEAN NOT NULL DEFAULT false, "activatedBy" VARCHAR(150), "activatedByUserId" TEXT, "activatedAt" TIMESTAMP(3), "notes" VARCHAR(500));
CREATE TABLE "fin_config" ("legalEntityId" TEXT PRIMARY KEY REFERENCES "LegalEntity"("id") ON DELETE RESTRICT, "levels" JSONB NOT NULL, "financeRequired" BOOLEAN NOT NULL DEFAULT true, "updatedBy" VARCHAR(150) NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fin_config_niveles" CHECK (jsonb_array_length("levels") >= 2));

CREATE TABLE "fin_expediente" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT, "employeeId" TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT, "contractId" TEXT NOT NULL REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "regime" VARCHAR(30) NOT NULL, "establishment" VARCHAR(200), "costCenterId" TEXT, "snapshot" JSONB NOT NULL, "hiredOn" DATE NOT NULL, "recognizedFrom" DATE NOT NULL, "proposedEnd" DATE NOT NULL, "causeCode" VARCHAR(40) NOT NULL, "grounds" VARCHAR(4000) NOT NULL, "legalNotes" VARCHAR(2000),
  "noticeGivenOn" DATE, "status" VARCHAR(24) NOT NULL DEFAULT 'SOLICITADO', "cycle" INTEGER NOT NULL DEFAULT 1, "exceptionalClose" VARCHAR(1000), "terminationAppliedAt" TIMESTAMP(3), "requestedBy" VARCHAR(150) NOT NULL, "requestedByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "fin_expediente_employeeId_idx" ON "fin_expediente"("employeeId");
CREATE INDEX "fin_expediente_status_idx" ON "fin_expediente"("legalEntityId","status");
CREATE UNIQUE INDEX "fin_expediente_contrato_abierto_uq" ON "fin_expediente"("contractId") WHERE "status" NOT IN ('RECHAZADO','CERRADO');

CREATE TABLE "fin_evento" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "action" VARCHAR(40) NOT NULL, "fromStatus" VARCHAR(24), "toStatus" VARCHAR(24), "detail" JSONB, "performedBy" VARCHAR(150) NOT NULL, "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "fin_evento_caseId_idx" ON "fin_evento"("caseId","performedAt");
CREATE TABLE "fin_control" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "code" VARCHAR(30) NOT NULL, "outcome" VARCHAR(12) NOT NULL DEFAULT 'SIN_REVISAR' CHECK ("outcome" IN ('SIN_REVISAR','OK','ALERTA','BLOQUEA')), "detail" VARCHAR(1000), "automatic" BOOLEAN NOT NULL DEFAULT false, "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "reviewedBy" VARCHAR(150), "reviewedAt" TIMESTAMP(3), CONSTRAINT "fin_control_uq" UNIQUE ("caseId","code"));
CREATE TABLE "fin_aprobacion" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "stage" VARCHAR(10) NOT NULL CHECK ("stage" IN ('SOLICITUD','CALCULO')), "cycle" INTEGER NOT NULL, "level" INTEGER NOT NULL, "levelName" VARCHAR(80) NOT NULL, "decision" VARCHAR(10) NOT NULL CHECK ("decision" IN ('APROBAR','RECHAZAR','OBSERVAR')), "comment" VARCHAR(1000), "calculationId" TEXT, "userId" TEXT NOT NULL, "userEmail" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fin_aprobacion_uq" UNIQUE ("caseId","stage","cycle","level"), CONSTRAINT "fin_aprobacion_persona_uq" UNIQUE ("caseId","stage","cycle","userId"));
CREATE TABLE "fin_tramite" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "kind" VARCHAR(30) NOT NULL, "dueDate" DATE, "status" VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("status" IN ('PENDIENTE','EFECTUADO','NO_APLICA')), "doneOn" DATE, "externalRef" VARCHAR(120), "responsible" VARCHAR(150), "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentSha256" CHAR(64), "notes" VARCHAR(500), CONSTRAINT "fin_tramite_uq" UNIQUE ("caseId","cycle","kind"), CONSTRAINT "fin_tramite_evidencia" CHECK ("status" <> 'EFECTUADO' OR ("doneOn" IS NOT NULL AND "externalRef" IS NOT NULL AND "documentId" IS NOT NULL)));
CREATE TABLE "fin_calculo" ("id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "kind" VARCHAR(12) NOT NULL CHECK ("kind" IN ('SIMULACION','DEFINITIVO')), "input" JSONB NOT NULL, "result" JSONB NOT NULL, "sha256" CHAR(64) NOT NULL, "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "fin_calculo_caseId_idx" ON "fin_calculo"("caseId","createdAt");
CREATE TABLE "fin_previsional" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "institution" VARCHAR(30) NOT NULL, "periodKey" VARCHAR(7) NOT NULL, "declared" BOOLEAN, "paid" BOOLEAN, "difference" DECIMAL(18,2), "certificateId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "certificateSha256" CHAR(64), "state" VARCHAR(18) NOT NULL, "registeredBy" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fin_previsional_uq" UNIQUE ("caseId","institution","periodKey"));
CREATE TABLE "fin_retencion" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "component" VARCHAR(14) NOT NULL CHECK ("component" IN ('REMUNERACION','INDEMNIZACION','FERIADO')), "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" > 0), "basis" VARCHAR(500) NOT NULL, "registeredBy" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fin_retencion_uq" UNIQUE ("caseId","cycle","orderId","component"));
CREATE TABLE "fin_ratificacion" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "mode" VARCHAR(16) NOT NULL CHECK ("mode" IN ('PRESENCIAL','ELECTRONICA_DT','EXCEPCION')), "result" VARCHAR(14) NOT NULL CHECK ("result" IN ('ACEPTADO','CON_RESERVA','RECHAZADO','NO_FIRMADO','NO_EXIGIBLE')), "ratifiedOn" DATE NOT NULL, "officerName" VARCHAR(150), "officerKind" VARCHAR(30), "office" VARCHAR(150), "reference" VARCHAR(120) NOT NULL, "reservation" VARCHAR(2000), "paymentDue" DATE, "documentId" TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentSha256" CHAR(64) NOT NULL, "registeredBy" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "fin_documento" ("id" TEXT PRIMARY KEY, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "kind" VARCHAR(20) NOT NULL, "documentId" TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "version" INTEGER NOT NULL, "sha256" CHAR(64) NOT NULL, "createdBy" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "fin_pago" ("id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "caseId" TEXT NOT NULL REFERENCES "fin_expediente"("id") ON DELETE RESTRICT, "cycle" INTEGER NOT NULL, "calculationId" TEXT NOT NULL REFERENCES "fin_calculo"("id") ON DELETE RESTRICT, "kind" VARCHAR(12) NOT NULL CHECK ("kind" IN ('TRABAJADOR','JUDICIAL')), "orderId" TEXT REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "accountId" TEXT REFERENCES "rj_cuenta"("id") ON DELETE RESTRICT, "method" VARCHAR(14) NOT NULL CHECK ("method" IN ('TRANSFERENCIA','VALE_VISTA','OTRO')), "accountMask" VARCHAR(20), "installment" INTEGER NOT NULL DEFAULT 1, "dueDate" DATE, "interest" DECIMAL(18,2), "readjustment" VARCHAR(200), "accelerationClause" VARCHAR(500), "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" > 0), "paidAmount" DECIMAL(18,2) NOT NULL DEFAULT 0, "conciliatedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "status" VARCHAR(12) NOT NULL DEFAULT 'PREPARADO' CHECK ("status" IN ('PREPARADO','REVISADO','AUTORIZADO','PARCIAL','PAGADO','RECHAZADO','CONCILIADO','ANULADO')), "preparedBy" VARCHAR(150) NOT NULL, "preparedByUserId" TEXT NOT NULL, "reviewedByUserId" TEXT, "authorizedByUserId" TEXT, "reason" VARCHAR(500), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fin_pago_segregacion" CHECK (("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "preparedByUserId") AND ("authorizedByUserId" IS NULL OR ("authorizedByUserId" <> "preparedByUserId" AND "authorizedByUserId" <> "reviewedByUserId"))));
CREATE INDEX "fin_pago_caseId_idx" ON "fin_pago"("caseId");
CREATE TABLE "fin_pago_movimiento" ("id" TEXT PRIMARY KEY, "paymentId" TEXT NOT NULL REFERENCES "fin_pago"("id") ON DELETE RESTRICT, "kind" VARCHAR(22) NOT NULL CHECK ("kind" IN ('PAGO','RECHAZO','CONCILIACION','CONCILIACION_FALLIDA')), "amount" DECIMAL(18,2) NOT NULL, "movementDate" DATE NOT NULL, "operationId" VARCHAR(100), "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentSha256" CHAR(64), "evidence" VARCHAR(500), "performedBy" VARCHAR(150) NOT NULL, "performedByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX "fin_pago_operacion_uq" ON "fin_pago_movimiento"("operationId") WHERE "kind" = 'PAGO';
CREATE TABLE "fin_auditor_ejecucion" ("id" TEXT PRIMARY KEY, "ranBy" VARCHAR(150) NOT NULL, "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "findingsCount" INTEGER NOT NULL, "findings" JSONB NOT NULL, "sha256" CHAR(64) NOT NULL);

CREATE FUNCTION fin_sin_borrado() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FIN_GUARD: los antecedentes de desvinculación no se eliminan'; END $$;
CREATE TRIGGER fin_expediente_sin_borrado BEFORE DELETE ON "fin_expediente" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE TRIGGER fin_control_sin_borrado BEFORE DELETE ON "fin_control" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE TRIGGER fin_tramite_sin_borrado BEFORE DELETE ON "fin_tramite" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE TRIGGER fin_previsional_sin_borrado BEFORE DELETE ON "fin_previsional" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE TRIGGER fin_retencion_sin_borrado BEFORE DELETE ON "fin_retencion" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE TRIGGER fin_pago_sin_borrado BEFORE DELETE ON "fin_pago" FOR EACH ROW EXECUTE FUNCTION fin_sin_borrado();
CREATE FUNCTION fin_regla_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'FIN_GUARD: las reglas no se eliminan; se derogan'; END IF;
  IF NEW."params" IS DISTINCT FROM OLD."params" OR NEW."code" IS DISTINCT FROM OLD."code" OR NEW."version" IS DISTINCT FROM OLD."version" OR NEW."regime" IS DISTINCT FROM OLD."regime" THEN RAISE EXCEPTION 'FIN_GUARD: una regla cambia creando una versión nueva'; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER fin_regla_guard BEFORE UPDATE OR DELETE ON "fin_regla" FOR EACH ROW EXECUTE FUNCTION fin_regla_guard();
CREATE TRIGGER fin_evento_inmutable BEFORE UPDATE OR DELETE ON "fin_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_aprobacion_inmutable BEFORE UPDATE OR DELETE ON "fin_aprobacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_calculo_inmutable BEFORE UPDATE OR DELETE ON "fin_calculo" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_ratificacion_inmutable BEFORE UPDATE OR DELETE ON "fin_ratificacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_documento_inmutable BEFORE UPDATE OR DELETE ON "fin_documento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_movimiento_inmutable BEFORE UPDATE OR DELETE ON "fin_pago_movimiento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fin_auditor_inmutable BEFORE UPDATE OR DELETE ON "fin_auditor_ejecucion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

INSERT INTO "fin_regimen" ("regime") VALUES ('CODIGO_TRABAJO'),('LEY_19070'),('LEY_21109'),('LEY_19464'),('LEY_19378'),('ESTATUTO_ADMINISTRATIVO'),('ESTATUTO_MUNICIPAL'),('OTRO');

INSERT INTO "fin_regla" ("id","code","regime","category","title","article","source","effectiveFrom","params","notes") VALUES
('fr-1','CAUSAL:159_1','CODIGO_TRABAJO','CAUSAL','Mutuo acuerdo de las partes','CT art. 159 N.° 1','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"NINGUNO"}',NULL),
('fr-2','CAUSAL:159_2','CODIGO_TRABAJO','CAUSAL','Renuncia del trabajador','CT art. 159 N.° 2','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"NINGUNO"}',NULL),
('fr-3','CAUSAL:159_3','CODIGO_TRABAJO','CAUSAL','Muerte del trabajador','CT art. 159 N.° 3','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"NINGUNO"}','Suscripción por sucesores por confirmar'),
('fr-4','CAUSAL:159_4','CODIGO_TRABAJO','CAUSAL','Vencimiento del plazo convenido','CT art. 159 N.° 4','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"3_HABILES"}',NULL),
('fr-5','CAUSAL:159_5','CODIGO_TRABAJO','CAUSAL','Conclusión del trabajo o servicio','CT art. 159 N.° 5','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"3_HABILES"}','Indemnización especial por obra o faena por definir'),
('fr-6','CAUSAL:159_6','CODIGO_TRABAJO','CAUSAL','Caso fortuito o fuerza mayor','CT art. 159 N.° 6','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"6_HABILES"}',NULL),
('fr-7','CAUSAL:160','CODIGO_TRABAJO','CAUSAL','Despido disciplinario','CT art. 160','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"3_HABILES"}','Exige hechos en que se funda'),
('fr-8','CAUSAL:161_1','CODIGO_TRABAJO','CAUSAL','Necesidades de la empresa','CT art. 161 inc. 1','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"30_DIAS","substitutive":true,"years":true,"afc":true}',NULL),
('fr-9','CAUSAL:161_2','CODIGO_TRABAJO','CAUSAL','Desahucio escrito','CT art. 161 inc. 2','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"30_DIAS","substitutive":true,"years":true,"afc":true}','Solo para cargos previstos por la ley'),
('fr-10','CAUSAL:163_BIS','CODIGO_TRABAJO','CAUSAL','Procedimiento concursal de liquidación','CT art. 163 bis','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"6_HABILES","substitutive":true,"years":true,"afc":true}','Plazos y prestaciones por confirmar'),
('fr-11','CAUSAL:SENTENCIA','CODIGO_TRABAJO','CAUSAL','Término por sentencia judicial','CT arts. 168 a 173','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"notice":"NINGUNO"}','Prestaciones según sentencia'),
('fr-20','CAUSAL:DOC_72','LEY_19070','CAUSAL','Causales del Estatuto Docente','Ley 19.070 art. 72','DFL 1 de 1996 (MINEDUC), Estatuto Docente. BCN LeyChile','1900-01-01','{}','Causales y prestaciones específicas por definir'),
('fr-21','CAUSAL:ASI_21109','LEY_21109','CAUSAL','Término, Asistentes de la Educación (SLEP)','Ley 21.109, artículo por confirmar','Ley 21.109. BCN LeyChile','1900-01-01','{}','Aplicación según entidad empleadora por confirmar'),
('fr-22','CAUSAL:ASI_19464','LEY_19464','CAUSAL','Término, Asistentes de la Educación (Ley 19.464)','Ley 19.464, artículo por confirmar','Ley 19.464. BCN LeyChile','1900-01-01','{}','Aplicación según entidad empleadora por confirmar'),
('fr-23','CAUSAL:APS_48','LEY_19378','CAUSAL','Causales del Estatuto de APS','Ley 19.378 art. 48','Ley 19.378. BCN LeyChile','1900-01-01','{}','Causales y prestaciones específicas por definir'),
('fr-30','CT_IAS','CODIGO_TRABAJO','PRESTACION','Indemnización por años de servicio','CT arts. 163 y 172','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"daysPerYear":30,"fractionMonths":6,"maxDays":330,"minYears":1,"capUF":90}','Parámetros indicados en FIN-01; contratos anteriores a 14-08-1981 por confirmar'),
('fr-31','CT_SUSTITUTIVA','CODIGO_TRABAJO','PRESTACION','Indemnización sustitutiva del aviso previo','CT arts. 161 y 162','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"days":30}',NULL),
('fr-32','CT_FERIADO','CODIGO_TRABAJO','PRESTACION','Compensación de feriado legal y proporcional','CT arts. 67 a 73','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{}','Valorización y tratamiento tributario por confirmar'),
('fr-33','CT_AFC','CODIGO_TRABAJO','PRESTACION','Imputación de aportes al Seguro de Cesantía','Ley 19.728','Ley 19.728. BCN LeyChile','1900-01-01','{}','Jurisprudencia sobre imputación por confirmar'),
('fr-40','PLAZO:30_DIAS','CODIGO_TRABAJO','PLAZO','Aviso con 30 días de anticipación','CT art. 162','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"days":30,"unit":"CORRIDOS","before":true}',NULL),
('fr-41','PLAZO:3_HABILES','CODIGO_TRABAJO','PLAZO','Aviso dentro de 3 días hábiles','CT art. 162','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"days":3,"unit":"HABILES"}','Cómputo de sábados por confirmar'),
('fr-42','PLAZO:6_HABILES','CODIGO_TRABAJO','PLAZO','Aviso dentro de 6 días hábiles','CT art. 162','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"days":6,"unit":"HABILES"}','Cómputo de sábados por confirmar'),
('fr-43','PLAZO:FINIQUITO','CODIGO_TRABAJO','PLAZO','Otorgar finiquito y poner pago a disposición','CT art. 177','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{"days":10,"unit":"HABILES"}','Plazo general indicado en FIN-01'),
('fr-50','EXC:LICENCIA_161','CODIGO_TRABAJO','EXCEPCION','Art. 161 no invocable con licencia médica','CT art. 161 inc. final','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{}',NULL),
('fr-51','EXC:NULIDAD_162','CODIGO_TRABAJO','EXCEPCION','Cotizaciones impagas y nulidad del despido','CT art. 162 inc. 5','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{}',NULL),
('fr-52','EXC:ALIMENTOS_13','CODIGO_TRABAJO','EXCEPCION','Retención alimenticia sobre finiquitos','Ley 14.908 art. 13; Ley 21.389','DFL 1 de 2000 (MINJUS), Ley 14.908; Ley 21.389. BCN LeyChile','1900-01-01','{}','Base y comunicación al tribunal por confirmar'),
('fr-53','EXC:FUEROS','CODIGO_TRABAJO','EXCEPCION','Fueros y necesidad de desafuero','CT art. 174 y normas de fuero','DFL 1 de 2005 (MINTRAB), Código del Trabajo. BCN LeyChile','1900-01-01','{}',NULL);

INSERT INTO "gd_categoria" ("id","code","name","description","documentKind","isOfficial","signaturePolicy","deliveryRequired","allowUpload","sensitive","active","createdBy","updatedAt") VALUES
('gdcat_fin_antecedente','FINIQUITO_ANTECEDENTE','Antecedente de desvinculación','Comprobantes, certificados y evidencias del expediente','OTRO',false,'NO_REQUIERE',false,true,true,true,'migracion',CURRENT_TIMESTAMP),
('gdcat_fin_generado','FINIQUITO_DOCUMENTO','Carta de término, finiquito o declaración','Documentos generados por GPR para el expediente','OTRO',false,'NO_REQUIERE',false,false,true,true,'migracion',CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_fin_view','finiquito.view','Consultar desvinculaciones','PEOPLE','Expedientes, cálculos y documentos',CURRENT_TIMESTAMP),
('perm_fin_manage','finiquito.manage','Gestionar desvinculaciones','PEOPLE','Solicitudes, controles, cartas y trámites',CURRENT_TIMESTAMP),
('perm_fin_calc','finiquito.calculate','Calcular finiquitos','PEOPLE','Simulaciones y cálculos',CURRENT_TIMESTAMP),
('perm_fin_legal','finiquito.legal.validate','Validar matriz normativa','PEOPLE','Validar reglas y activar regímenes',CURRENT_TIMESTAMP),
('perm_fin_l1','finiquito.approve.l1','Aprobar desvinculación nivel 1','PEOPLE','Jefe de Unidad o responsable operativo',CURRENT_TIMESTAMP),
('perm_fin_l2','finiquito.approve.l2','Aprobar desvinculación nivel 2','PEOPLE','Director de Personas',CURRENT_TIMESTAMP),
('perm_fin_finance','finiquito.approve.finance','Autorización financiera de finiquitos','PAYROLL','Área de Finanzas',CURRENT_TIMESTAMP),
('perm_fin_ratify','finiquito.ratify','Registrar ratificaciones','PEOPLE','Evidencia de ratificación',CURRENT_TIMESTAMP),
('perm_fin_pp','finiquito.payment.prepare','Preparar pagos de finiquito','PAYROLL','Preparación de pagos',CURRENT_TIMESTAMP),
('perm_fin_pr','finiquito.payment.review','Revisar pagos de finiquito','PAYROLL','Revisión de pagos',CURRENT_TIMESTAMP),
('perm_fin_pa','finiquito.payment.authorize','Autorizar pagos de finiquito','PAYROLL','Autorización de pagos',CURRENT_TIMESTAMP),
('perm_fin_pg','finiquito.payment.register','Registrar y conciliar pagos de finiquito','PAYROLL','Registro y conciliación',CURRENT_TIMESTAMP),
('perm_fin_audit','finiquito.audit','Auditoría de finiquitos','PEOPLE','Agente Auditor e informes',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
