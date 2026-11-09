import { Injectable, ServiceUnavailableException } from '@nestjs/common';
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

  private browser() {
    const found = CANDIDATES.find((p) => existsSync(p));
    if (!found) throw new ServiceUnavailableException('No hay un navegador Chrome/Edge para generar el PDF oficial de la liquidación (configure PDF_CHROME_PATH)');
    return found;
  }

  /** Logo del empleador incrustado (data URI) desde la carpeta pública de la web; sin logo si no existe. */
  private logo(data: PayslipData): string | null {
    const url = data.employer?.logoUrl;
    if (!url) return null;
    const dir = process.env.BRANDING_PUBLIC_DIR ?? resolve(process.cwd(), '..', 'web', 'public');
    const file = join(dir, decodeURIComponent(url.replace(/^\/+/, '')));
    if (!file.startsWith(resolve(dir)) || !existsSync(file)) return null;
    return `data:image/png;base64,${readFileSync(file).toString('base64')}`;
  }

  async render(data: PayslipData): Promise<Buffer> {
    return this.renderHtml(renderPayslipDocument(data, { logoSrc: this.logo(data) }));
  }

  /** Imprime un documento HTML completo con el mismo motor local (sin servicios externos). */
  async renderHtml(document: string): Promise<Buffer> {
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
