CREATE TABLE "WorkRequest" (
  "id" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "type" VARCHAR(30) NOT NULL,
  "workDate" TIMESTAMP(3) NOT NULL,
  "startTime" VARCHAR(5),
  "endTime" VARCHAR(5),
  "minutes" INTEGER NOT NULL,
  "reason" VARCHAR(500),
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "WorkRequest_employeeId_workDate_idx" ON "WorkRequest"("employeeId","workDate");
CREATE INDEX "WorkRequest_status_idx" ON "WorkRequest"("status");

CREATE TABLE "WorkRequestReviewAudit" (
  "id" TEXT NOT NULL,
  "workRequestId" TEXT NOT NULL,
  "stage" VARCHAR(20) NOT NULL,
  "decision" VARCHAR(20) NOT NULL,
  "reviewerUserId" TEXT NOT NULL,
  "reviewerEmployeeId" TEXT,
  "comment" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkRequestReviewAudit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkRequestReviewAudit_request_fkey" FOREIGN KEY ("workRequestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "WorkRequestReviewAudit_request_stage_idx" ON "WorkRequestReviewAudit"("workRequestId","stage");
