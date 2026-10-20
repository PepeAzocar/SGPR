-- Fase 7: trazabilidad de aprobación por jefatura y RR.HH.
CREATE TABLE "RequestReviewAudit" (
  "id" TEXT NOT NULL,
  "leaveId" TEXT NOT NULL,
  "stage" VARCHAR(20) NOT NULL,
  "decision" VARCHAR(20) NOT NULL,
  "reviewerUserId" TEXT NOT NULL,
  "reviewerEmployeeId" TEXT,
  "comment" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RequestReviewAudit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RequestReviewAudit_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "Leave"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "RequestReviewAudit_reviewerUserId_fkey" FOREIGN KEY ("reviewerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "RequestReviewAudit_leaveId_stage_idx" ON "RequestReviewAudit"("leaveId", "stage");

INSERT INTO "AccessPermission" ("id","code","name","module","description","createdAt") VALUES
('perm_requests_team_review','requests.team.review','Revisar solicitudes del equipo','PEOPLE','Permite a una jefatura resolver solicitudes únicamente de colaboradores bajo su ámbito organizacional',CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "AccessRole" ("id","code","name","description","isActive","createdAt","updatedAt") VALUES
('role_people_manager','PEOPLE_MANAGER','Jefatura','Revisión de solicitudes del equipo bajo responsabilidad organizacional',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE r.code='PEOPLE_MANAGER' AND p.code='requests.team.review'
ON CONFLICT DO NOTHING;
