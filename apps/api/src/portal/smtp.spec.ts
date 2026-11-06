import { createServer, type AddressInfo } from 'node:net';
import { buildMessage, smtpConfigFromEnv, smtpSend } from './services/smtp.js';

/** Servidor SMTP falso (solo memoria): valida el diálogo del cliente sin enviar correos reales. */
function sink() {
  const received: Array<{ from: string; to: string; data: string; auth: string[] }> = [];
  const server = createServer((s) => {
    s.setEncoding('utf8');
    s.on('error', () => undefined);
    let buf = '', inData = false, mail = { from: '', to: '', data: '', auth: [] as string[] }, authStep = 0;
    s.write('220 sink ESMTP\r\n');
    s.on('data', (d: string) => {
      buf += d;
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mail.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false;
          received.push(mail); mail = { from: '', to: '', data: '', auth: [] }; s.write('250 OK\r\n'); continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (authStep > 0) { mail.auth.push(Buffer.from(line, 'base64').toString()); s.write(authStep++ === 1 ? '334 UGFzc3dvcmQ6\r\n' : '235 ok\r\n'); if (authStep > 2) authStep = 0; continue; }
        if (/^EHLO/.test(line)) s.write('250-sink\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') { authStep = 1; s.write('334 VXNlcm5hbWU6\r\n'); }
        else if (/^MAIL FROM/.test(line)) { mail.from = line; s.write('250 OK\r\n'); }
        else if (/^RCPT TO/.test(line)) { mail.to = line; s.write('250 OK\r\n'); }
        else if (line === 'DATA') { inData = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
        else s.write('500 ?\r\n');
      }
    });
  });
  return { server, received };
}

describe('Portal — canal de correo SMTP (configuración externa)', () => {
  it('envía el mensaje con autenticación y cuerpo UTF-8 (servidor falso local)', async () => {
    const { server, received } = sink();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    await smtpSend({ host: '127.0.0.1', port, secure: 'none', user: 'usuario-prueba', pass: 'clave-prueba', from: 'GPR <no-responder@gpr.local>' }, 'persona@empresa.cl', 'Tu contraseña fue cambiada', 'Línea con ñ y tildes.\n.línea que empieza con punto');
    server.close();
    expect(received).toHaveLength(1);
    expect(received[0].from).toBe('MAIL FROM:<no-responder@gpr.local>');
    expect(received[0].to).toBe('RCPT TO:<persona@empresa.cl>');
    expect(received[0].auth).toEqual(['usuario-prueba', 'clave-prueba']);
    const body = received[0].data.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(body, 'base64').toString()).toContain('Línea con ñ y tildes.');
    expect(received[0].data).toContain('Subject: =?UTF-8?B?');
  });

  it('rechaza destinatarios con inyección de encabezados', async () => {
    await expect(smtpSend({ host: '127.0.0.1', port: 1, secure: 'none', from: 'a@b.cl' }, 'x@y.cl\r\nBcc: z@w.cl', 's', 't')).rejects.toThrow(/Destinatario/);
    expect(buildMessage('a@b.cl', 'c@d.cl', 'Asunto\r\nBcc: x@y.cl', 't')).not.toMatch(/\r\nBcc:/);
  });

  it('solo acepta SMTP sin cifrado contra localhost; sin configuración no hay canal', () => {
    const env = { ...process.env };
    process.env.PORTAL_SMTP_HOST = 'smtp.proveedor.cl'; process.env.PORTAL_SMTP_FROM = 'a@b.cl'; process.env.PORTAL_SMTP_SECURE = 'none';
    expect(smtpConfigFromEnv()).toBeNull();
    process.env.PORTAL_SMTP_SECURE = 'tls';
    expect(smtpConfigFromEnv()).toMatchObject({ host: 'smtp.proveedor.cl', port: 465, secure: 'tls' });
    delete process.env.PORTAL_SMTP_HOST;
    expect(smtpConfigFromEnv()).toBeNull();
    process.env = env;
  });
});
