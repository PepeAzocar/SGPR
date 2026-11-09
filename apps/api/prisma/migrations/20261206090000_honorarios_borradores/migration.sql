-- Honorarios: borradores incompletos, solicitud de activación y roles de función. No asigna roles a ningún usuario.
ALTER TABLE "hon_contrato"
  ALTER COLUMN "departmentId" DROP NOT NULL,
  ALTER COLUMN "responsibleUserId" DROP NOT NULL,
  ALTER COLUMN "serviceObject" DROP NOT NULL,
  ALTER COLUMN "activities" DROP NOT NULL,
  ALTER COLUMN "deliverables" DROP NOT NULL,
  ALTER COLUMN "totalAmount" DROP NOT NULL,
  ALTER COLUMN "economicTerms" DROP NOT NULL,
  ADD COLUMN "activationRequestedBy" VARCHAR(150),
  ADD COLUMN "activationRequestedAt" TIMESTAMP(3),
  ADD CONSTRAINT "hon_contrato_completo_ck" CHECK ("status" IN ('BORRADOR','ANULADO') OR ("departmentId" IS NOT NULL AND "responsibleUserId" IS NOT NULL AND "serviceObject" IS NOT NULL AND "activities" IS NOT NULL AND "deliverables" IS NOT NULL AND "totalAmount" IS NOT NULL AND "economicTerms" IS NOT NULL AND "activationRequestedAt" IS NOT NULL));

INSERT INTO "AccessRole" ("id", "code", "name", "description", "isActive", "createdAt", "updatedAt") VALUES
('role_hon_reception', 'HON_RECEPTION', 'Responsable de recepción de Honorarios', 'Emite la recepción conforme de los contratos en que está designado', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_hon_activation', 'HON_CONTRACT_ACTIVATION', 'Activador de contratos de Honorarios', 'Activa contratos registrados por otra persona', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r JOIN "AccessPermission" p ON (r.code = 'HON_RECEPTION' AND p.code IN ('honorarios.reception', 'honorarios.view')) OR (r.code = 'HON_CONTRACT_ACTIVATION' AND p.code IN ('honorarios.contract.activate', 'honorarios.view'))
ON CONFLICT DO NOTHING;
