import { BankPaymentsModule } from './bank-payments/bank-payments.module.js';
import { PayrollMassModule } from './payroll-mass/payroll-mass.module.js';
import { HonorariosModule } from './honorarios/honorarios.module.js';
import { JudicialRetentionsModule } from './judicial-retentions/judicial-retentions.module.js';
import { SeparationsModule } from './separations/separations.module.js';
import { PeopleSearchModule } from './people-search/people-search.module.js';
import { PrivacyModule } from './privacy/privacy.module.js';
import { PayrollBooksModule } from './payroll-books/payroll-books.module.js';
import { PreviredModule } from './previred/previred.module.js';
import { TaxDeclarationsModule } from './tax-declarations/tax-declarations.module.js';
import { PayrollRegularizationsModule } from './payroll-regularizations/payroll-regularizations.module.js';
import { MaintainerAuditModule } from './common/maintainer-audit/maintainer-audit.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter.js';
import { EmployerScopeGuard, RequestContextInterceptor } from './common/security/employer-scope.js';
import { AppController } from './app.controller.js';
import { HealthController } from './common/surface/health.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { PermissionsGuard } from './common/guards/permissions.guard.js';
import { EmployeesModule } from './employees/employees.module.js';
import { DepartmentsModule } from './departments/departments.module.js';
import { OrgUnitsModule } from './org-units/org-units.module.js';
import { OrgImportModule } from './org-import/org-import.module.js';
import { MasterDataModule } from './master-data/master-data.module.js';
import { OrgDeleteModule } from './org-delete/org-delete.module.js';
import { PositionCatalogsModule } from './position-catalogs/position-catalogs.module.js';
import { PositionsModule } from './positions/positions.module.js';
import { ContractsModule } from './contracts/contracts.module.js';
import { EventReasonConfigModule } from './event-reason-config/event-reason-config.module.js';
import { LeavesModule } from './leaves/leaves.module.js';
import { HrSupplementalModule } from './hr-supplemental/hr-supplemental.module.js';
import { BienniumFactorsModule } from './biennium-factors/biennium-factors.module.js';
import { BienniumsModule } from './bienniums/bienniums.module.js';
import { CalculationProceduresModule } from './calculation-procedures/calculation-procedures.module.js';
import { MedicalLeavesModule } from './medical-leaves/medical-leaves.module.js';
import { UnionsModule } from './unions/unions.module.js';
import { FamilyAllowanceModule } from './family-allowance/family-allowance.module.js';
import { PayrollPeriodsModule } from './payroll-periods/payroll-periods.module.js';
import { PayrollConceptsModule } from './payroll-concepts/payroll-concepts.module.js';
import { PayrollResultsModule } from './payroll-results/payroll-results.module.js';
import { AfpEntitiesModule } from './afp-entities/afp-entities.module.js';
import { HealthInstitutionsModule } from './health-institutions/health-institutions.module.js';
import { EconomicIndicatorsModule } from './economic-indicators/economic-indicators.module.js';
import { TaxBracketsModule } from './tax-brackets/tax-brackets.module.js';
import { EmployeeAfpModule } from './employee-afp/employee-afp.module.js';
import { EmployeePensionSavingsModule } from './employee-pension-savings/employee-pension-savings.module.js';
import { HealthAffiliationsModule } from './health-affiliations/health-affiliations.module.js';
import { LegalEntitiesModule } from './legal-entities/legal-entities.module.js';
import { CompanyLogoModule } from './legal-entities/company-logo.module.js';
import { BusinessUnitsModule } from './business-units/business-units.module.js';
import { DivisionsModule } from './divisions/divisions.module.js';
import { CostCentersModule } from './cost-centers/cost-centers.module.js';
import { CargosModule } from './cargos/cargos.module.js';
import { MutualitiesModule } from './mutualities/mutualities.module.js';
import { CcafsModule } from './ccafs/ccafs.module.js';
import { CountriesModule } from './countries/countries.module.js';
import { RegionsModule } from './regions/regions.module.js';
import { CommunesModule } from './communes/communes.module.js';
import { NationalitiesModule } from './nationalities/nationalities.module.js';
import { LaborRegimesModule } from './labor-regimes/labor-regimes.module.js';
import { ContractTypesModule } from './contract-types/contract-types.module.js';
import { StaffCategoriesModule } from './staff-categories/staff-categories.module.js';
import { LegalParametersModule } from './legal-parameters/legal-parameters.module.js';
import { PayrollCalendarModule } from './payroll-calendar/payroll-calendar.module.js';
import { PayrollDataModule } from './payroll-data/payroll-data.module.js';
import { IntegrationOutboxModule } from './integration/integration-outbox.module.js';
import { IntegrationModule } from './integration/integration.module.js';
import { IdentityModule } from './common/identity/identity.module.js';
import { OwnRemunerationGuard } from './common/identity/own-remuneration.guard.js';
import { PayrollRunModule } from './payroll-run/payroll-run.module.js';
import { PayrollEngineModule } from './payroll-engine/payroll-engine.module.js';
import { TargetGroupsModule } from './target-groups/target-groups.module.js';
import { AccumulatorsModule } from './accumulators/accumulators.module.js';
import { EventTypesModule } from './event-types/event-types.module.js';
import { EventReasonsModule } from './event-reasons/event-reasons.module.js';
import { EmployeeEventsModule } from './employee-events/employee-events.module.js';
import { BanksModule } from './banks/banks.module.js';
import { BankAccountTypesModule } from './bank-account-types/bank-account-types.module.js';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module.js';
import { EmployeeBankAccountsModule } from './employee-bank-accounts/employee-bank-accounts.module.js';
import { PayrollVariablesModule } from './payroll-variables/payroll-variables.module.js';
import { PayrollParametersModule } from './payroll-parameters/payroll-parameters.module.js';
import { PayrollTablesModule } from './payroll-tables/payroll-tables.module.js';
import { PayrollFormulasModule } from './payroll-formulas/payroll-formulas.module.js';
import { PayrollSequenceModule } from './payroll-sequence/payroll-sequence.module.js';
import { PayrollInputsModule } from './payroll-inputs/payroll-inputs.module.js';
import { ContractDocumentsModule } from './contract-documents/contract-documents.module.js';
import { ApsModule } from './aps/aps.module.js';
import { ApsCareerModule } from './aps-career/aps-career.module.js';
import { MeModule } from './me/me.module.js';
import { SecurityModule } from './security/security.module.js';
import { WorkRequestsModule } from './work-requests/work-requests.module.js';
import { OvertimeValuationModule } from './overtime-valuation/overtime-valuation.module.js';
import { EmployeeAddressesModule } from './employee-addresses/employee-addresses.module.js';
import { EmployeePhonesModule } from './employee-phones/employee-phones.module.js';
import { ContractAnnexesModule } from './contract-annexes/contract-annexes.module.js';
import { DocumentManagementModule } from './document-management/document-management.module.js';
import { ElectronicSignatureModule } from './electronic-signature/electronic-signature.module.js';
import { PortalModule } from './portal/portal.module.js';
import { PayrollAccountingModule } from './payroll-accounting/payroll-accounting.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    MaintainerAuditModule,
    PayrollRegularizationsModule,
    BankPaymentsModule,
    PayrollMassModule,
    TaxDeclarationsModule,
    HonorariosModule,
    JudicialRetentionsModule,
    SeparationsModule,
    PeopleSearchModule,
    PrivacyModule, PayrollBooksModule, PreviredModule,
    AuthModule,
    EmployeesModule,
    DepartmentsModule,
    OrgUnitsModule,
    OrgImportModule,
    MasterDataModule,
    OrgDeleteModule,
    PositionCatalogsModule,
    PositionsModule,
    ContractsModule,
    EventReasonConfigModule,
    LeavesModule,
    HrSupplementalModule,
    BienniumFactorsModule,
    BienniumsModule,
    CalculationProceduresModule,
    MedicalLeavesModule,
    UnionsModule,
    FamilyAllowanceModule,
    PayrollPeriodsModule,
    PayrollConceptsModule,
    PayrollAccountingModule,
    PayrollResultsModule,
    AfpEntitiesModule,
    HealthInstitutionsModule,
    EconomicIndicatorsModule,
    TaxBracketsModule,
    EmployeeAfpModule,
    EmployeePensionSavingsModule,
    HealthAffiliationsModule,
    LegalEntitiesModule,
    CompanyLogoModule,
    BusinessUnitsModule,
    DivisionsModule,
    CostCentersModule,
    CargosModule,
    MutualitiesModule,
    CcafsModule,
    CountriesModule,
    RegionsModule,
    CommunesModule,
    NationalitiesModule,
    LaborRegimesModule,
    ContractTypesModule,
    StaffCategoriesModule,
    LegalParametersModule,
    PayrollCalendarModule,
    PayrollDataModule,
    IntegrationOutboxModule,
    IntegrationModule,
    PayrollRunModule,
    IdentityModule,
    PayrollEngineModule,
    TargetGroupsModule,
    AccumulatorsModule,
    EventTypesModule,
    EventReasonsModule,
    EmployeeEventsModule,
    BanksModule,
    BankAccountTypesModule,
    PaymentMethodsModule,
    EmployeeBankAccountsModule,
    PayrollVariablesModule,
    PayrollParametersModule,
    PayrollTablesModule,
    PayrollFormulasModule,
    PayrollSequenceModule,
    PayrollInputsModule,
    ContractDocumentsModule,
    ApsModule,
    ApsCareerModule,
    MeModule,
    SecurityModule,
    WorkRequestsModule,
    OvertimeValuationModule,
    EmployeeAddressesModule,
    EmployeePhonesModule,
    ContractAnnexesModule,
    // GPR-GD (Gestión Documental) y GPR-FE (Firma Electrónica).
    DocumentManagementModule,
    ElectronicSignatureModule,
    PortalModule,
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: PrismaExceptionFilter },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: OwnRemunerationGuard },
    { provide: APP_GUARD, useClass: EmployerScopeGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
  ],
})
export class AppModule {}
