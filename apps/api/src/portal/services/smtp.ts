import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';

/**
 * Cliente SMTP mínimo (sin dependencias) para el canal de correo real del portal. Se configura solo con
 * variables de entorno (proveedor externo elegido por la empresa); no incluye cuentas ni credenciales.
 *   PORTAL_SMTP_HOST, PORTAL_SMTP_PORT, PORTAL_SMTP_SECURE (tls | starttls | none), PORTAL_SMTP_USER,
 *   PORTAL_SMTP_PASS, PORTAL_SMTP_FROM.
 * 'none' (sin cifrado) solo se acepta contra localhost: sirve para servidores de prueba locales.
 */
export interface SmtpConfig { host: string; port: number; secure: 'tls' | 'starttls' | 'none'; user?: string; pass?: string; from: string; timeoutMs?: number }

export function smtpConfigFromEnv(): SmtpConfig | null {
  const host = process.env.PORTAL_SMTP_HOST;
  const from = process.env.PORTAL_SMTP_FROM;
  if (!host || !from) return null;
  const secure = (process.env.PORTAL_SMTP_SECURE ?? 'tls').toLowerCase() as SmtpConfig['secure'];
  if (!['tls', 'starttls', 'none'].includes(secure)) return null;
  if (secure === 'none' && !['localhost', '127.0.0.1', '::1'].includes(host)) return null;
  return { host, from, secure, port: Number(process.env.PORTAL_SMTP_PORT ?? (secure === 'tls' ? 465 : 587)), user: process.env.PORTAL_SMTP_USER || undefined, pass: process.env.PORTAL_SMTP_PASS || undefined };
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const clean = (s: string) => s.replace(/[\r\n]/g, '');

export function buildMessage(from: string, to: string, subject: string, text: string, date = new Date()) {
  const body = b64(text).replace(/(.{76})/g, '$1\r\n');
  return [
    `From: ${clean(from)}`, `To: ${clean(to)}`, `Subject: ${header(clean(subject))}`, `Date: ${date.toUTCString()}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body, '',
  ].join('\r\n');
}

class Conversation {
  private buf = '';
  private waiters: Array<(line: string) => void> = [];
  constructor(public socket: Socket | TLSSocket) { this.attach(socket); }
  attach(s: Socket | TLSSocket) {
    this.socket = s;
    s.setEncoding('utf8');
    s.on('data', (d: string) => {
      this.buf += d;
      let m: RegExpExecArray | null;
      // Una respuesta termina en la línea "NNN texto" (las intermedias usan "NNN-").
      while ((m = /^(\d{3}) [^\r\n]*\r?\n/m.exec(this.buf))) {
        const end = m.index + m[0].length;
        const resp = this.buf.slice(0, end);
        this.buf = this.buf.slice(end);
        this.waiters.shift()?.(resp);
      }
    });
  }
  read(): Promise<string> { return new Promise((r) => this.waiters.push(r)); }
  async cmd(line: string | null, expect: number) {
    if (line !== null) this.socket.write(`${line}\r\n`);
    const resp = await this.read();
    if (Number(resp.slice(0, 3)) !== expect) throw new Error(`SMTP: se esperaba ${expect} y se recibió ${resp.trim().slice(0, 120)}`);
    return resp;
  }
}

export async function smtpSend(cfg: SmtpConfig, to: string, subject: string, text: string): Promise<void> {
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(to)) throw new Error('Destinatario inválido');
  const timeout = cfg.timeoutMs ?? 15_000;
  const socket: Socket | TLSSocket = cfg.secure === 'tls' ? tlsConnect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : netConnect({ host: cfg.host, port: cfg.port });
  socket.setTimeout(timeout, () => socket.destroy(new Error('SMTP: tiempo de espera agotado')));
  const failed = new Promise<never>((_r, rej) => socket.once('error', rej));
  const run = async () => {
    const c = new Conversation(socket);
    await c.cmd(null, 220);
    await c.cmd('EHLO gpr.local', 250);
    if (cfg.secure === 'starttls') {
      await c.cmd('STARTTLS', 220);
      const secured = tlsConnect({ socket, servername: cfg.host });
      await new Promise<void>((res, rej) => { secured.once('secureConnect', res); secured.once('error', rej); });
      c.attach(secured);
      await c.cmd('EHLO gpr.local', 250);
    }
    if (cfg.user) {
      await c.cmd('AUTH LOGIN', 334);
      await c.cmd(b64(cfg.user), 334);
      await c.cmd(b64(cfg.pass ?? ''), 235);
    }
    const fromAddr = /<([^>]+)>/.exec(cfg.from)?.[1] ?? cfg.from;
    await c.cmd(`MAIL FROM:<${clean(fromAddr)}>`, 250);
    await c.cmd(`RCPT TO:<${clean(to)}>`, 250);
    await c.cmd('DATA', 354);
    const msg = buildMessage(cfg.from, to, subject, text).replace(/^\./gm, '..');
    await c.cmd(`${msg}\r\n.`, 250);
    // Cierre ordenado: se espera la respuesta 221 antes de cerrar la conexión.
    await c.cmd('QUIT', 221).catch(() => undefined);
    c.socket.end();
  };
  try { await Promise.race([run(), failed]); } finally { socket.destroy(); }
}
