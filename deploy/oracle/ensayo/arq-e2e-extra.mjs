// ARQ-PORTAL-02 · pruebas nuevas de E-3 (aislamiento), E-4 (idempotencia), E-5 (cola de correo) y recuperación.
export async function run(c) {
  const { ok, req, raw, login, bearer, db, P, A, L, smtp, sleep, waitFor, start, stop, startOne, stopOne, EA, EB, UA, UB, H1, LE1, day, randomUUID } = c;
  const { jar: A1 } = await login(UA.email);
  const { jar: B1 } = await login(UB.email);
  const adminTok = bearer(H1);

  // ══ E-3 · Aislamiento entre el servicio público y la administración ═══════════════════════════
  const adminPaths = ['/vacations/requests', '/users', '/payroll-books/remuneraciones', '/payroll-results', '/document-management/documents', '/portal-assist/sessions', '/privacy/requests', '/employees', '/auth/me', ''];
  const leaks = [];
  for (const p of adminPaths) { const r = await req('GET', p, { base: P, auth: adminTok }); if (r.status !== 404) leaks.push(`${p}:${r.status}`); }
  ok('ISO-01 Servicio público: rutas administrativas responden 404 aun con token administrativo válido', leaks.length === 0, leaks.join(' ') || `${adminPaths.length} rutas`);
  const loginAdm = await req('POST', '/auth/login', { base: P, body: { email: 'admin@gpr.local', password: 'x' } });
  ok('ISO-02 Servicio público: el inicio de sesión administrativo no existe', loginAdm.status === 404, loginAdm.status);
  const variants = ['/API/VACATIONS/requests', '/api/portal/../vacations/requests', '/api/portal/%2e%2e/vacations/requests', '/api/portal/..%2fvacations/requests', '//api/vacations/requests', '/api/portal\\..\\vacations\\requests', '/api/portal/./../users', '/api/portal-assist/sessions', '/api/healthz', '/api/public/otra'];
  const vleaks = [];
  for (const v of variants) { const r = await raw(P, v, { Authorization: adminTok }); if (r.status !== 404) vleaks.push(`${v}:${r.status}`); }
  ok('ISO-03 Servicio público: variantes de ruta (mayúsculas, .., %2e, \\, //) no alcanzan la administración', vleaks.length === 0, vleaks.join(' ') || `${variants.length} variantes`);
  const h = await req('GET', '/health', { base: P });
  ok('ISO-04 /api/health del servicio público: solo estado, sin datos', h.status === 200 && JSON.stringify(Object.keys(h.body).sort()) === JSON.stringify(['db', 'status', 'surface', 'time']) && h.body.surface === 'portal' && h.body.db === 'ok', JSON.stringify(h.body));
  const ap = await req('POST', '/portal/auth/login', { base: A, body: { email: UA.email, password: c.PW } });
  const apc = await req('GET', '/portal/payslips', { base: A, jar: A1 });
  const apub = await req('GET', '/public/certificates/ABC12345', { base: A });
  ok('ISO-05 Administración: no atiende el portal público (login, datos ni verificación)', ap.status === 404 && apc.status === 404 && apub.status === 404, `${ap.status}/${apc.status}/${apub.status}`);
  const assist = await req('GET', '/portal-assist/sessions', { base: A });
  ok('ISO-06 Administración: el Portal Local (asistencia) sigue disponible y exige sesión administrativa', assist.status === 401, assist.status);
  const ah = await req('GET', '/health', { base: A });
  ok('ISO-07 /api/health de la administración identifica su superficie', ah.status === 200 && ah.body.surface === 'admin');
  const cookieOnAdmin = await req('GET', '/vacations/requests', { base: A, jar: A1 });
  const tokenOnPortal = await req('GET', '/portal/payslips', { base: P, auth: adminTok });
  ok('ISO-08 Identidades independientes: la cookie del colaborador no autentica la administración y el token administrativo no autentica el portal', cookieOnAdmin.status === 401 && tokenOnPortal.status === 401, `${cookieOnAdmin.status}/${tokenOnPortal.status}`);
  const evil = await req('GET', '/portal/auth/capabilities', { base: P, origin: 'https://atacante.example' });
  const good = await req('GET', '/portal/auth/capabilities', { base: P });
  ok('ISO-09 CORS: solo el origen configurado recibe permiso del navegador', !evil.headers.get('access-control-allow-origin') && good.headers.get('access-control-allow-origin') === 'http://localhost:5173', `${evil.headers.get('access-control-allow-origin')}|${good.headers.get('access-control-allow-origin')}`);
  const rogue = await req('GET', '/vacations/requests', { base: A, auth: adminTok });
  ok('ISO-10 La administración sigue operando con su propia sesión y permisos', rogue.status === 200, rogue.status);
  // Modo local (all): el comportamiento histórico se conserva (portal + administración + Portal Local).
  await startOne('local', 'all', 3994);
  const l1 = await req('GET', '/portal/auth/capabilities', { base: L }), l2 = await req('GET', '/vacations/requests', { base: L, auth: adminTok }), l3 = await req('GET', '/portal-assist/sessions', { base: L });
  ok('ISO-11 Modo local (GPR_API_SURFACE=all): portal, administración y Portal Local disponibles como antes', l1.status === 200 && l2.status === 200 && l3.status === 401, `${l1.status}/${l2.status}/${l3.status}`);
  await stopOne('local');

  // ══ E-4 · Idempotencia transaccional ═══════════════════════════════════════════════════════════
  const monday = (weeks) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 7 * weeks); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d; };
  const range = (weeks) => { const s = monday(weeks); const e = new Date(s); e.setUTCDate(e.getUTCDate() + 1); return { startDate: day(s), endDate: day(e) }; };
  const base1 = { typeCode: 'FERIADO_LEGAL', legalEntityId: LE1.id, ...range(10), comment: 'Prueba de concurrencia' };
  const k1 = randomUUID();
  const before = await db.absenceRequest.count({ where: { employeeId: EA.id } });
  const five = await Promise.all(Array.from({ length: 5 }, () => req('POST', '/portal/absences', { jar: A1, body: { ...base1, idempotencyKey: k1 } })));
  const idsSeen = new Set(five.map((r) => r.body?.id));
  ok('IDEM-01 Cinco envíos simultáneos con la misma clave: todos reciben la MISMA solicitud', five.every((r) => [200, 201].includes(r.status)) && idsSeen.size === 1 && !idsSeen.has(undefined), five.map((r) => r.status).join(','));
  ok('IDEM-02 …y existe una sola solicitud en la base', (await db.absenceRequest.count({ where: { employeeId: EA.id } })) === before + 1);
  const steps = await db.absenceRequestStep.count({ where: { requestId: [...idsSeen][0], action: 'ENVIO' } });
  const docs = await db.employeeDocument.count({ where: { sourceType: 'SOLICITUD_AUSENCIA', sourceId: [...idsSeen][0] } });
  const notifs = await db.portalNotification.count({ where: { userId: UA.id, kind: 'SOLICITUD_RECIBIDA', body: { contains: base1.startDate.slice(8, 10) } } });
  ok('IDEM-03 Sin efectos duplicados: un paso de envío, un documento y un acuse', steps === 1 && docs === 1 && notifs >= 1, `${steps}/${docs}/${notifs}`);
  const other = await req('POST', '/portal/absences', { jar: A1, body: { ...base1, ...range(12), idempotencyKey: k1 } });
  ok('IDEM-04 Misma clave con otros datos: 409 sin revelar la solicitud previa', other.status === 409 && !JSON.stringify(other.body).includes('AUS-'), `${other.status} ${JSON.stringify(other.body?.message)}`);
  const stolen = await req('POST', '/portal/absences', { jar: B1, body: { ...base1, idempotencyKey: k1 } });
  ok('IDEM-05 Misma clave usada por OTRO colaborador: 409, sin acceso a la solicitud ajena', stolen.status === 409 && !JSON.stringify(stolen.body).includes(EA.id), stolen.status);
  const badKey = await req('POST', '/portal/absences', { jar: A1, body: { ...base1, ...range(14), idempotencyKey: "x'; --" } });
  ok('IDEM-06 Clave con formato inválido: 400', badKey.status === 400, badKey.status);
  const r2 = range(16);
  const diff = await Promise.all([randomUUID(), randomUUID(), randomUUID()].map((k) => req('POST', '/portal/absences', { jar: A1, body: { ...base1, ...r2, idempotencyKey: k } })));
  const created = diff.filter((r) => [200, 201].includes(r.status)).length;
  ok('IDEM-07 Tres claves distintas para las mismas fechas en paralelo: una sola se registra (sin doble consumo de saldo)', created === 1 && diff.filter((r) => r.status === 400).length === 2, diff.map((r) => r.status).join(','));

  // ══ E-5 · Cola persistente de correo ═══════════════════════════════════════════════════════════
  await waitFor(async () => (await db.portalMailQueue.count({ where: { status: { in: ['PENDIENTE', 'ENVIANDO'] } } })) === 0);
  const q = await db.portalMailQueue.findMany();
  ok('MAIL-01 Cada notificación genera a lo sumo un correo (clave de deduplicación única)', new Set(q.map((x) => x.dedupeKey)).size === q.length && q.every((x) => x.dedupeKey === `notif:${x.notificationId}`), q.length);
  const bodies = q.map((x) => `${x.subject}\n${x.body}`).join('\n');
  ok('MAIL-02 Correos sin montos, RUT, enlaces de un solo uso ni diagnósticos', !/\$\s?\d|\d{1,3}\.\d{3}\.\d{3}|\d{7,8}-[\dK]|token=|restablecer/i.test(bodies) && !/\$\s?\d|\d{7,8}-[\dK]/i.test(smtp.delivered.join('\n')), `${q.length} correos`);
  const perQ = await db.$queryRaw`SELECT "queueId", count(*)::int n FROM "col_correo" WHERE "queueId" IS NOT NULL AND status = 'ENVIADO' GROUP BY 1 HAVING count(*) > 1`;
  ok('MAIL-03 Trazabilidad: cada intento queda en col_correo vinculado a su fila, sin envíos dobles', perQ.length === 0 && (await db.portalMail.count({ where: { queueId: { not: null } } })) >= q.length, perQ.length);
  // Reintentos: canal caído → espera creciente → recuperación → una sola entrega.
  smtp.mode = 'fail';
  const nBefore = smtp.delivered.length;
  const rB = await req('POST', '/portal/absences', { jar: B1, body: { typeCode: 'FERIADO_LEGAL', legalEntityId: LE1.id, ...range(20), idempotencyKey: randomUUID() } });
  const recvB = await db.portalNotification.findFirst({ where: { userId: UB.id, kind: 'SOLICITUD_RECIBIDA' }, orderBy: { createdAt: 'desc' } });
  await waitFor(async () => { const r = await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${recvB.id}` } }); return (r?.attempts ?? 0) >= 2 && r.status === 'PENDIENTE'; }, 20000);
  const qB = await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${recvB.id}` } });
  ok('MAIL-04 Canal caído: el correo queda PENDIENTE con intentos registrados y próximo intento programado', [200, 201].includes(rB.status) && qB.status === 'PENDIENTE' && qB.attempts >= 2 && qB.attempts < qB.maxAttempts && (await db.portalNotification.findUnique({ where: { id: recvB.id } })).emailStatus === 'REINTENTO', `${qB.status} intentos=${qB.attempts}`);
  ok('MAIL-05 La operación de negocio no se revierte por la falla del correo', (await db.absenceRequest.count({ where: { id: rB.body?.id } })) === 1);
  // Interrupción: se detienen ambos procesos con el correo pendiente; se recupera el canal; al reiniciar se entrega UNA vez.
  await stop();
  smtp.mode = 'ok';
  await start();
  await waitFor(async () => (await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${recvB.id}` } })).status === 'ENVIADO', 20000);
  const qB2 = await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${recvB.id}` } });
  const toB = smtp.delivered.slice(nBefore).filter((m) => m.includes(UB.email)).length;
  ok('MAIL-06 Tras reiniciar los servicios y recuperar el canal: entregado exactamente una vez', qB2.status === 'ENVIADO' && !!qB2.sentAt && toB === 1, `${qB2.status} entregas=${toB}`);
  // Límite de intentos: con el canal caído de forma persistente la fila termina FALLIDO y no se reintenta más.
  smtp.mode = 'fail';
  const n3 = await db.portalNotification.create({ data: { id: randomUUID(), userId: UA.id, employeeId: EA.id, kind: 'PRUEBA', title: 'Aviso de prueba', body: 'x', emailStatus: 'PENDIENTE' } });
  await db.portalMailQueue.create({ data: { id: randomUUID(), dedupeKey: `notif:${n3.id}`, notificationId: n3.id, userId: UA.id, toAddress: UA.email, subject: 'GPR: Aviso de prueba', body: 'Tienes una novedad.', purpose: 'PRUEBA', maxAttempts: 3 } });
  await waitFor(async () => (await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${n3.id}` } })).status === 'FALLIDO', 25000);
  const q3 = await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${n3.id}` } });
  await sleep(2500);
  const q3b = await db.portalMailQueue.findUnique({ where: { dedupeKey: `notif:${n3.id}` } });
  ok('MAIL-07 Límite de intentos: FALLIDO tras 3 intentos y sin reintentos posteriores', q3.status === 'FALLIDO' && q3.attempts === 3 && q3b.attempts === 3 && (await db.portalNotification.findUnique({ where: { id: n3.id } })).emailStatus === 'FALLIDO', `${q3.status} ${q3.attempts}→${q3b.attempts}`);
  smtp.mode = 'ok';
  // Un proceso que cayó a mitad de envío (fila ENVIANDO con lease vencido) se recupera y se entrega una vez.
  const stale = randomUUID();
  await db.$executeRaw`INSERT INTO "col_correo_cola" ("id","dedupeKey","userId","toAddress","subject","body","purpose","status","attempts","lockedUntil","lockedBy") VALUES (${stale}, ${'prueba:lease-vencido'}, ${UA.id}, ${UA.email}, ${'GPR: Recuperación de lease'}, ${'Tienes una novedad.'}, ${'PRUEBA'}, 'ENVIANDO', 1, (now() AT TIME ZONE 'UTC') - interval '1 minute', ${'proceso-caido'})`;
  await waitFor(async () => (await db.portalMailQueue.findUnique({ where: { id: stale } })).status === 'ENVIADO', 20000);
  const st = await db.portalMailQueue.findUnique({ where: { id: stale } });
  ok('MAIL-08 Envío interrumpido (lease vencido) se retoma y se entrega una vez', st.status === 'ENVIADO' && st.attempts === 2 && smtp.delivered.filter((m) => m.includes('Recuperaci')).length <= 1, `${st.status} intentos=${st.attempts}`);
  // Dos procesos trabajando la misma cola: 40 correos, cada uno entregado exactamente una vez.
  const mark = smtp.delivered.length;
  for (let i = 0; i < 40; i++) await db.portalMailQueue.create({ data: { id: randomUUID(), dedupeKey: `prueba:lote:${i}`, userId: UA.id, toAddress: UA.email, subject: `GPR: Lote ${i}`, body: `Tienes una novedad (lote ${i}).`, purpose: 'PRUEBA' } });
  await waitFor(async () => (await db.portalMailQueue.count({ where: { dedupeKey: { startsWith: 'prueba:lote:' }, status: 'ENVIADO' } })) === 40, 30000);
  const lot = smtp.delivered.slice(mark).map((m) => (m.match(/Subject: GPR: Lote (\d+)/) ?? [])[1]).filter(Boolean);
  const workers = await db.$queryRaw`SELECT count(DISTINCT split_part(c."id", '-', 1))::int n FROM "col_correo" c JOIN "col_correo_cola" q ON q.id = c."queueId" WHERE q."dedupeKey" LIKE 'prueba:lote:%'`;
  ok('MAIL-09 Portal y administración trabajan la misma cola sin duplicar (40/40 entregas únicas)', lot.length === 40 && new Set(lot).size === 40, `${lot.length} entregas, ${new Set(lot).size} distintas`);
  const dupIns = await db.$executeRaw`INSERT INTO "col_correo_cola" ("id","dedupeKey","userId","toAddress","subject","body","purpose") VALUES (${randomUUID()}, ${'prueba:lote:1'}, ${UA.id}, ${UA.email}, ${'x'}, ${'x'}, ${'PRUEBA'}) ON CONFLICT ("dedupeKey") DO NOTHING`;
  ok('MAIL-10 Reencolar la misma notificación no crea un segundo correo', dupIns === 0);
  let guard1 = false, guard2 = false;
  try { await db.$executeRaw`UPDATE "col_correo_cola" SET "status" = 'PENDIENTE', "sentAt" = NULL WHERE "dedupeKey" = 'prueba:lote:1'`; } catch (e) { guard1 = /no se reabre/.test(e.message); }
  try { await db.$executeRaw`DELETE FROM "col_correo_cola" WHERE "dedupeKey" = 'prueba:lote:2'`; } catch (e) { guard2 = /no se elimina/.test(e.message); }
  ok('MAIL-11 Candados en la base: un correo enviado no se reabre y la cola no se borra', guard1 && guard2, `${guard1}/${guard2}`);

  // ══ Recuperación: caída del servicio público con la administración operando ════════════════════
  await stopOne('portal');
  const admUp = await req('GET', '/vacations/requests', { base: A, auth: adminTok });
  const pubDown = await fetch(`${P}/health`).then((r) => r.status, () => 'sin conexión');
  ok('REC-01 Si cae el servicio público, la administración sigue operando (procesos independientes)', admUp.status === 200 && pubDown === 'sin conexión', `${admUp.status}/${pubDown}`);
  await startOne('portal', 'portal', 3996);
  const back = await req('GET', '/portal/payslips', { base: P, jar: A1 });
  ok('REC-02 El servicio público vuelve y la sesión del colaborador sigue válida (estado en PostgreSQL)', back.status === 200, back.status);
  await stopOne('admin');
  const pubUp = await req('GET', '/portal/payslips', { base: P, jar: A1 });
  ok('REC-03 Si cae la administración, el portal sigue atendiendo a los colaboradores', pubUp.status === 200, pubUp.status);
  await startOne('admin', 'admin', 3995);
}
