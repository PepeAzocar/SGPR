import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { CompanyLogoService } from '../legal-entities/company-logo.service.js';
import { withCompanyLogo } from '../legal-entities/logo-html.js';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PAYSLIP_FORMAT_VERSION, renderPayslipDocument, type PayslipData } from './payslip-template.js';

const run = promisify(execFile);
const CANDIDATES = [
  process.env.PDF_CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter((p): p is string => !!p);

/**
 * LIQ-OFICIAL: PDF del recibo oficial desde la plantilla ÚNICA (payslip-template), con el mismo motor de
 * impresión del navegador (Chrome/Edge sin interfaz, sin servicios externos). Un perfil temporal aislado
 * evita interferir con el navegador del usuario. Si no hay navegador disponible, la emisión se rechaza
 * (nunca se emite un formato alternativo).
 */
@Injectable()
export class PayslipPdfService {
  readonly formatVersion = PAYSLIP_FORMAT_VERSION;
  constructor(@Optional() private readonly logos?: CompanyLogoService) {}

  private browser() {
    const found = CANDIDATES.find((p) => existsSync(p));
    if (!found) throw new ServiceUnavailableException('No hay un navegador Chrome/Edge para generar el PDF oficial de la liquidación (configure PDF_CHROME_PATH)');
    return found;
  }

  /** LOGO-01: logotipo corporativo registrado de la empresa (data URI desde la base); sin logotipo, solo la identificación. */
  private logo(data: PayslipData): string | null {
    const url = data.employer?.logoUrl;
    return url && /^data:image\/(png|jpeg|webp);base64,/.test(url) ? url : null;
  }

  /** LOGO-01: documento HTML con el logotipo corporativo de la empresa (para su vista de impresión en la web). */
  async brand(html: string, legalEntityId: string | null | undefined): Promise<string> {
    return legalEntityId && this.logos ? withCompanyLogo(html, await this.logos.dataUri(legalEntityId)) : html;
  }

  async render(data: PayslipData): Promise<Buffer> {
    return this.renderHtml(renderPayslipDocument(data, { logoSrc: this.logo(data) }));
  }

  /**
   * Imprime un documento HTML completo con el mismo motor local (sin servicios externos). Con `legalEntityId`, LOGO-01
   * antepone el logotipo corporativo registrado de esa empresa (sin logotipo, el documento queda igual).
   */
  async renderHtml(document: string, opts: { legalEntityId?: string | null } = {}): Promise<Buffer> {
    if (opts.legalEntityId && this.logos) document = withCompanyLogo(document, await this.logos.dataUri(opts.legalEntityId));
    const browser = this.browser();
    const dir = mkdtempSync(join(tmpdir(), 'gpr-liq-'));
    try {
      const html = join(dir, 'liquidacion.html');
      const out = join(dir, 'liquidacion.pdf');
      writeFileSync(html, document, 'utf8');
      await run(browser, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        `--user-data-dir=${join(dir, 'perfil')}`, '--no-pdf-header-footer', `--print-to-pdf=${out}`, pathToFileURL(html).href,
      ], { timeout: 60_000, windowsHide: true });
      if (!existsSync(out)) throw new ServiceUnavailableException('El navegador no generó el PDF oficial de la liquidación');
      return readFileSync(out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
