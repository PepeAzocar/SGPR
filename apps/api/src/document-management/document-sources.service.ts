import { PayrollResultsService } from '../payroll-results/payroll-results.service.js';
import { PayslipPdfService } from '../payroll-results/payslip-pdf.service.js';
import { PAYSLIP_FORMAT_VERSION, type PayslipData } from '../payroll-results/payslip-template.js';
/** Marca de versión con el recibo oficial (gd_version.changeReason). */
export const OFFICIAL_MARK = 'FORMATO_OFICIAL';
import { Injectable, Optional } from '@nestjs/common';
import { CompanyLogoService } from '../legal-entities/company-logo.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';
import { buildPdf, htmlToText } from '../common/pdf/simple-pdf.js';
import { formatRut } from '../common/validators/rut.util.js';
import { DocumentManagementService, identHeader, type DocumentIdent } from './document-management.service.js';
import { payrollTitle, periodKey, resolveCategory, safeFileName, SOURCE_KINDS } from './rules.js';

const clp = (v: unknown) => `$ ${Number(v ?? 0).toLocaleString('es-CL', { maximumFractionDigits: 0 })}`;
const fullName = (e: { firstName: string; lastName: string; secondLastName?: string | null }) => [e.firstName, e.lastName, e.secondLastName].filter(Boolean).join(' ');

export interface SyncReport { creados: number; existentes: number; anulados: number; sinCategoria: string[]; detalle: Array<{ origen: string; sourceId: string; resultado: string; documento?: string }> }

/**
 * GPR-GD — integración inicial con documentos ya existentes en GPR, SIN modificarlos:
 *  - contratos y anexos (GeneratedDocument / ContractAnnex);
 *  - liquidaciones DEFINITIVAS (PayrollResult FINAL): la regular y cada corrección definitiva se
 *    conservan como documentos separados (varias correcciones por colaborador y período).
 * Idempotente: un registro de origen genera un solo documento (índice único gd_documento_origen_unico).
 * Si el origen se anula, el documento se anula con motivo (nunca se elimina).
 */
@Injectable()
export class DocumentSourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gd: DocumentManagementService,
    private readonly results: PayrollResultsService,
    private readonly pdf: PayslipPdfService,
    @Optional() private readonly logos?: CompanyLogoService,
  ) {}

  /** LIQ-OFICIAL: PDF del recibo oficial (misma plantilla y mismos datos que el sistema administrativo). */
  private async officialPayslip(resultId: string) {
    return this.pdf.render((await this.results.receipt(resultId)) as unknown as PayslipData);
  }

  async sync(employeeId: string | undefined, user: AuthenticatedUser | null): Promise<SyncReport> {
    const scope = await this.gd.scope(user);
    const by = user?.email ?? 'sincronizacion-gd';
    const report: SyncReport = { creados: 0, existentes: 0, anulados: 0, sinCategoria: [], detalle: [] };
    const categories = await this.prisma.documentCategory.findMany({ where: { active: true } });
    const pick = (kind: string, le: string, regime: string | null) => resolveCategory(categories, kind, le, regime);

    // ── Contratos y anexos ────────────────────────────────────────────────────────────────
    const generated = await this.prisma.generatedDocument.findMany({
      where: { ...(employeeId ? { employeeId } : {}), ...(scope ? { contract: { legalEntityId: { in: scope } } } : {}) },
      include: { contract: { select: { id: true, legalEntityId: true, laborRegimeId: true, contractNumber: true } }, contractAnnex: { select: { id: true, effectiveFrom: true } } },
      orderBy: { generatedAt: 'asc' },
    });
    for (const g of generated) {
      const isAnnex = !!g.contractAnnex || g.documentType === 'ANEXO';
      const kind = isAnnex ? SOURCE_KINDS.ANEXO : g.documentType === 'CONTRATO' ? SOURCE_KINDS.CONTRATO : g.documentType;
      const sourceType = isAnnex ? 'ANEXO' : g.documentType === 'CONTRATO' ? 'CONTRATO' : 'PLANTILLA';
      await this.syncOne(report, sourceType, g.id, g.status === 'CANCELLED' ? g.cancelReason ?? 'Documento de origen anulado' : null, by, async () => {
        const category = pick(kind, g.contract.legalEntityId, g.contract.laborRegimeId);
        if (!category) { report.sinCategoria.push(`${kind} (${g.documentNumber})`); return null; }
        const title = `${isAnnex ? 'Anexo de contrato' : g.documentType === 'CONTRATO' ? 'Contrato de trabajo' : category.name} ${g.documentNumber}`;
        const logo = (await this.logos?.raw(g.contract.legalEntityId)) ?? null;
        const render = (ident: DocumentIdent) => buildPdf({ logo, title, header: identHeader(ident, g.documentNumber), lines: htmlToText(g.content).split('\n'), footer: `Origen GPR ${g.documentNumber} · SHA-256 del contenido de origen ${g.contentHash}` });
        return {
          data: {
            employeeId: g.employeeId, legalEntityId: g.contract.legalEntityId, laborRegimeId: g.contract.laborRegimeId, categoryId: category.id, title,
            sourceType, sourceId: g.id, contractId: g.contract.id, templateVersionId: g.templateVersionId, status: g.status === 'CANCELLED' ? 'BORRADOR' : 'VIGENTE',
            isOfficial: category.isOfficial, validFrom: g.effectiveDate, responsibleEmail: g.generatedBy,
          },
          version: { render, mimeType: 'application/pdf', originalName: `${safeFileName(title)}.pdf`, origin: 'SINCRONIZADO' },
          skipIfCancelled: g.status === 'CANCELLED',
        };
      });
    }

    // ── Liquidaciones definitivas (regular y cada corrección por separado) ─────────────────
    const results = await this.prisma.payrollResult.findMany({
      where: { status: 'FINAL', isCurrent: true, isBlocked: false, OR: [{ processId: null }, { process: { status: 'CLOSED' } }], ...(employeeId ? { employeeId } : {}), ...(scope ? { contract: { legalEntityId: { in: scope } } } : {}) },
      include: {
        process: { select: { type: true, correctionNumber: true, legalEntityId: true, laborRegimeId: true } },
        payrollPeriod: { select: { year: true, month: true } },
        contract: { select: { legalEntityId: true, laborRegimeId: true, contractNumber: true, legalEntity: { select: { name: true, legalName: true, rut: true } } } },
        employee: { select: { rut: true, firstName: true, lastName: true, secondLastName: true } },
        details: { where: { informative: false }, orderBy: [{ conceptType: 'asc' }, { sequence: 'asc' }], select: { conceptName: true, conceptType: true, amount: true } },
      },
      orderBy: [{ payrollPeriodId: 'asc' }, { resultSequence: 'asc' }],
    });
    for (const r of results) {
      const kind = (r.process?.type ?? r.resultType) === 'REGULAR' ? 'REGULAR' : 'CORRECTION';
      const docKind = kind === 'REGULAR' ? SOURCE_KINDS.LIQUIDACION_REGULAR : SOURCE_KINDS.LIQUIDACION_CORRECCION;
      const le = r.process?.legalEntityId ?? r.contract.legalEntityId;
      const regime = r.process?.laborRegimeId ?? r.contract.laborRegimeId;
      const key = periodKey(r.payrollPeriod.year, r.payrollPeriod.month);
      const correction = kind === 'CORRECTION' ? r.process?.correctionNumber ?? r.resultSequence : null;
      await this.syncOne(report, 'LIQUIDACION', r.id, null, by, async () => {
        const category = pick(docKind, le, regime);
        if (!category) { report.sinCategoria.push(`${docKind} (${key})`); return null; }
        const title = payrollTitle(kind, key, correction);
        const buffer = await this.officialPayslip(r.id);
        return {
          data: {
            employeeId: r.employeeId, legalEntityId: le, laborRegimeId: regime, categoryId: category.id, title, sourceType: 'LIQUIDACION', sourceId: r.id,
            contractId: r.contractId, payrollResultId: r.id, periodKey: key, processType: kind, correctionNumber: correction, status: 'VIGENTE', isOfficial: category.isOfficial,
          },
          version: { buffer, mimeType: 'application/pdf', originalName: `${safeFileName(title)}.pdf`, origin: 'SINCRONIZADO', changeReason: `${OFFICIAL_MARK} ${PAYSLIP_FORMAT_VERSION}` },
          // Emisión: la liquidación queda emitida (publicada en el expediente); entrega y recepción se registran aparte.
          issueDelivery: true,
        };
      }, (doc) => this.upgradeToOfficial(doc.id, r.id, by, report));
    }
    await this.gd.audit(this.prisma, { employeeId: employeeId ?? null, action: 'SINCRONIZACION', by, detail: { creados: report.creados, existentes: report.existentes, anulados: report.anulados, sinCategoria: report.sinCategoria } });
    return report;
  }

  private async syncOne(
    report: SyncReport, sourceType: string, sourceId: string, cancelledReason: string | null, by: string,
    build: () => Promise<{ data: Parameters<DocumentManagementService['createWithVersion']>[1]; version: Parameters<DocumentManagementService['createWithVersion']>[2]; skipIfCancelled?: boolean; issueDelivery?: boolean } | null>,
    upgrade?: (doc: { id: string; number: string; status: string }) => Promise<void>,
  ) {
    const existing = await this.prisma.employeeDocument.findFirst({ where: { sourceType, sourceId, isSimulation: false } });
    if (existing) {
      if (cancelledReason && existing.status !== 'ANULADO') {
        await this.gd.annul(existing.id, `Origen anulado en GPR: ${cancelledReason}`, null, by);
        report.anulados++;
        report.detalle.push({ origen: sourceType, sourceId, resultado: 'ANULADO', documento: existing.number });
      } else {
        report.existentes++;
        if (upgrade && existing.status !== 'ANULADO') await upgrade(existing);
      }
      return;
    }
    const built = await build();
    if (!built) { report.detalle.push({ origen: sourceType, sourceId, resultado: 'SIN_CATEGORIA' }); return; }
    if (built.skipIfCancelled) { report.detalle.push({ origen: sourceType, sourceId, resultado: 'ORIGEN_ANULADO_NO_INCORPORADO' }); return; }
    try {
      const { document, version } = await this.prisma.$transaction(async (tx) => {
        const created = await this.gd.createWithVersion(tx, built.data, built.version, by);
        if (built.issueDelivery) {
          await tx.documentDelivery.create({ data: { documentId: created.document.id, versionId: created.version.id, employeeId: created.document.employeeId!, legalEntityId: created.document.legalEntityId, status: 'EMITIDO', issuedBy: by } });
          await this.gd.audit(tx, { documentId: created.document.id, versionId: created.version.id, employeeId: created.document.employeeId, legalEntityId: created.document.legalEntityId, action: 'EMISION', by });
        }
        return created;
      });
      report.creados++;
      report.detalle.push({ origen: sourceType, sourceId, resultado: 'CREADO', documento: `${document.number} (sha256 ${version.sha256.slice(0, 12)}…)` });
    } catch (e) {
      // Carrera con otra sincronización: el índice único impide el duplicado.
      if ((e as { code?: string }).code === 'P2002') { report.existentes++; return; }
      throw e;
    }
  }

  /**
   * LIQ-OFICIAL: un documento de liquidación emitido antes de la unificación (PDF de texto, no oficial)
   * recibe UNA versión nueva con el recibo oficial; la versión anterior se conserva intacta. Los documentos
   * que ya tienen una versión oficial no se vuelven a generar (un formato futuro no altera lo emitido).
   */
  private async upgradeToOfficial(documentId: string, resultId: string, by: string, report: SyncReport) {
    const official = await this.prisma.employeeDocumentVersion.count({ where: { documentId, changeReason: { startsWith: OFFICIAL_MARK } } });
    if (official) return;
    const doc = await this.prisma.employeeDocument.findUniqueOrThrow({ where: { id: documentId } });
    const buffer = await this.officialPayslip(resultId);
    const v = await this.prisma.$transaction((tx) => this.gd.addVersion(tx, documentId, {
      buffer, mimeType: 'application/pdf', originalName: `${safeFileName(doc.title)}.pdf`, origin: 'SINCRONIZADO', changeReason: `${OFFICIAL_MARK} ${PAYSLIP_FORMAT_VERSION}`,
    }, `Unificación al recibo oficial de GPR (${PAYSLIP_FORMAT_VERSION}); la versión anterior se conserva`, by));
    report.detalle.push({ origen: 'LIQUIDACION', sourceId: resultId, resultado: 'FORMATO_OFICIAL', documento: `${doc.number} v${v.versionNumber}` });
  }
}
