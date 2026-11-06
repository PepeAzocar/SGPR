import { Injectable } from '@nestjs/common';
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
  constructor(private readonly prisma: PrismaService, private readonly gd: DocumentManagementService) {}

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
        const render = (ident: DocumentIdent) => buildPdf({ title, header: identHeader(ident, g.documentNumber), lines: htmlToText(g.content).split('\n'), footer: `Origen GPR ${g.documentNumber} · SHA-256 del contenido de origen ${g.contentHash}` });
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
      where: { status: 'FINAL', ...(employeeId ? { employeeId } : {}), ...(scope ? { contract: { legalEntityId: { in: scope } } } : {}) },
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
        const render = (ident: DocumentIdent) => this.payslipPdf(title, r, ident);
        return {
          data: {
            employeeId: r.employeeId, legalEntityId: le, laborRegimeId: regime, categoryId: category.id, title, sourceType: 'LIQUIDACION', sourceId: r.id,
            contractId: r.contractId, payrollResultId: r.id, periodKey: key, processType: kind, correctionNumber: correction, status: 'VIGENTE', isOfficial: category.isOfficial,
          },
          version: { render, mimeType: 'application/pdf', originalName: `${safeFileName(title)}.pdf`, origin: 'SINCRONIZADO' },
          // Emisión: la liquidación queda emitida (publicada en el expediente); entrega y recepción se registran aparte.
          issueDelivery: true,
        };
      });
    }
    await this.gd.audit(this.prisma, { employeeId: employeeId ?? null, action: 'SINCRONIZACION', by, detail: { creados: report.creados, existentes: report.existentes, anulados: report.anulados, sinCategoria: report.sinCategoria } });
    return report;
  }

  private async syncOne(
    report: SyncReport, sourceType: string, sourceId: string, cancelledReason: string | null, by: string,
    build: () => Promise<{ data: Parameters<DocumentManagementService['createWithVersion']>[1]; version: Parameters<DocumentManagementService['createWithVersion']>[2]; skipIfCancelled?: boolean; issueDelivery?: boolean } | null>,
  ) {
    const existing = await this.prisma.employeeDocument.findFirst({ where: { sourceType, sourceId, isSimulation: false } });
    if (existing) {
      if (cancelledReason && existing.status !== 'ANULADO') {
        await this.gd.annul(existing.id, `Origen anulado en GPR: ${cancelledReason}`, null, by);
        report.anulados++;
        report.detalle.push({ origen: sourceType, sourceId, resultado: 'ANULADO', documento: existing.number });
      } else {
        report.existentes++;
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
          await tx.documentDelivery.create({ data: { documentId: created.document.id, versionId: created.version.id, employeeId: created.document.employeeId, legalEntityId: created.document.legalEntityId, status: 'EMITIDO', issuedBy: by } });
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

  /** Liquidación en PDF a partir de lo YA calculado (no recalcula ni modifica la liquidación). */
  private payslipPdf(title: string, r: {
    netAmount: unknown; totalEarnings: unknown; totalDeductions: unknown; calculationDate: Date; id: string;
    contract: { contractNumber: string; legalEntity: { name: string; legalName: string | null; rut: string | null } };
    employee: { rut: string | null; firstName: string; lastName: string; secondLastName: string | null };
    details: Array<{ conceptName: string; conceptType: string; amount: unknown }>;
  }, ident: DocumentIdent) {
    const le = r.contract.legalEntity;
    const lines: Parameters<typeof buildPdf>[0]['lines'] = [
      { text: `Empleador: ${le.legalName ?? le.name}${le.rut ? ` · RUT ${formatRut(le.rut)}` : ''}` },
      { text: `Colaborador: ${fullName(r.employee)}${r.employee.rut ? ` · RUT ${formatRut(r.employee.rut)}` : ''}` },
      { text: `Contrato: ${r.contract.contractNumber}` },
      { text: 'HABERES', bold: true, gap: 10 },
      ...r.details.filter((d) => d.conceptType === 'EARNING').map((d) => `${d.conceptName}: ${clp(d.amount)}`),
      { text: `Total haberes: ${clp(r.totalEarnings)}`, bold: true },
      { text: 'DESCUENTOS', bold: true, gap: 10 },
      ...r.details.filter((d) => d.conceptType === 'DEDUCTION').map((d) => `${d.conceptName}: ${clp(d.amount)}`),
      { text: `Total descuentos: ${clp(r.totalDeductions)}`, bold: true },
      { text: `LÍQUIDO A PAGAR: ${clp(r.netAmount)}`, bold: true, size: 12, gap: 12 },
    ];
    return buildPdf({ title, header: identHeader(ident, `liquidacion ${r.id}`), lines, footer: `Liquidación definitiva GPR ${r.id} · calculada el ${r.calculationDate.toISOString().slice(0, 10)}` });
  }
}
