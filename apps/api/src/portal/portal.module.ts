import { PortalPrivacyController } from '../privacy/portal-privacy.controller.js';
import { PrivacyModule } from '../privacy/privacy.module.js';
import { Module } from '@nestjs/common';
import { DocumentManagementModule } from '../document-management/document-management.module.js';
import { PortalAuthController, PortalController, PortalSessionController, PublicCertificatesController } from './portal.controller.js';
import { VacationsAdminController } from './vacations-admin.controller.js';
import { PortalAssistController } from './portal-assist.controller.js';
import { PortalAssistService } from './services/portal-assist.service.js';
import { PortalSessionGuard } from './security/portal-session.guard.js';
import { PortalAuditService } from './services/portal-audit.service.js';
import { PortalMailService, PortalNotificationsService } from './services/notifications.service.js';
import { PortalMailQueueService } from './services/mail-queue.service.js';
import { PortalAuthService } from './services/portal-auth.service.js';
import { VacationService } from './services/vacation.service.js';
import { AbsenceRequestsService } from './services/absence-requests.service.js';
import { CompensatoryService, VacationProposalsService } from './services/compensatory.service.js';
import { CertificatesService } from './services/certificates.service.js';
import { VacationValuationService } from './services/valuation.service.js';
import { PortalAuditorService } from './services/auditor.service.js';
import { EmployeeRecordsService } from './services/employee-records.service.js';

/**
 * GPR — Portal del Colaborador: autoservicio laboral (autenticación propia por cookie de sesión),
 * feriado legal, descansos compensatorios, certificados y su administración interna. Reutiliza
 * Gestión Documental (documentos, versiones, SHA-256), el almacenamiento privado, RBAC y el alcance
 * por empresa. No modifica el motor de remuneraciones.
 */
@Module({
  imports: [PrivacyModule, DocumentManagementModule],
  controllers: [PortalAuthController, PortalSessionController, PortalController, PortalPrivacyController, PublicCertificatesController, VacationsAdminController, PortalAssistController],
  providers: [PortalSessionGuard, PortalAuditService, PortalMailService, PortalMailQueueService, PortalNotificationsService, PortalAuthService, VacationService, AbsenceRequestsService, CompensatoryService, VacationProposalsService, CertificatesService, VacationValuationService, PortalAuditorService, EmployeeRecordsService, PortalAssistService],
  exports: [VacationService, VacationValuationService, PortalAuditService],
})
export class PortalModule {}
