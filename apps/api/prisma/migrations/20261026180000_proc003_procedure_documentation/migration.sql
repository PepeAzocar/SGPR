-- PROC-003: documentación funcional y fundamento normativo versionados por procedimiento.
-- Aditiva: nuevo tipo de versión DOCUMENTATION (mismo ciclo de vida, vigencias, aprobación e
-- inmutabilidad de PROC-001/002); su contenido se guarda en "definition".
ALTER TABLE "CalculationProcedureVersion" DROP CONSTRAINT "CalculationProcedureVersion_kind_check";
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_kind_check" CHECK ("kind" IN ('APPLICABILITY', 'DEFINITION', 'DOCUMENTATION'));
ALTER TABLE "CalculationProcedureVersion" DROP CONSTRAINT "CalculationProcedureVersion_definition_check";
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_definition_check" CHECK (("kind" IN ('DEFINITION', 'DOCUMENTATION')) = ("definition" IS NOT NULL));
