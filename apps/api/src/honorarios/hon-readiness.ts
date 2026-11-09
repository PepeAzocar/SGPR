import type { PrismaService } from '../prisma/prisma.service.js';
import { GLOBAL_SCOPE } from '../common/security/employer-scope.js';
import { todayDay } from '../contracts/agreement-validity.js';
import { honorariosPaymentsEnabled, RETENTION_CODE } from './hon-constants.js';

export type ReadinessStatus = 'CUMPLIDO' | 'PENDIENTE' | 'POR_CONFIRMAR';
export interface ReadinessItem { area: string; code: string; label: string; status: ReadinessStatus; detail: string; action: string | null; owner: 'ADMINISTRADOR' | 'SISTEMA' }

const SWITCH = 'Interruptor de pagos', FORMAT = 'Formatos bancarios', PEOPLE = 'Permisos y responsables', TAX = 'Configuración tributaria', DOCS = 'Validación documental', FLOW = 'Circuitos de aprobación';
const FUNCTIONS: Array<[string, string]> = [
  ['honorarios.config', 'Configuración'], ['honorarios.contract.manage', 'Registro de contratos'], ['honorarios.contract.activate', 'Activación de contratos'],
  ['honorarios.document.register', 'Registro de antecedentes'], ['honorarios.sii.validate', 'Verificación SII'], ['honorarios.tax.review', 'Revisión tributaria'],
  ['honorarios.reception', 'Recepción conforme'], ['honorarios.minister.manage', 'Autorización de ministros de fe'], ['honorarios.enable', 'Habilitación para pago'],
  ['honorarios.extra.request', 'Solicitud extraordinaria'], ['honorarios.extra.review', 'Autorización extraordinaria nivel 1'], ['honorarios.extra.approve', 'Autorización extraordinaria nivel 2'],
  ['payroll.bank.generate', 'Generación de lotes'], ['payroll.bank.review', 'Aprobación bancaria nivel 1'], ['payroll.bank.approve', 'Aprobación bancaria nivel 2'],
  ['payroll.bank.download', 'Generación de archivo'], ['payroll.bank.reconcile', 'Carga y conciliación'], ['payroll.bank.format.manage', 'Configuración de formatos'], ['payroll.bank.format.publish', 'Publicación de formatos'],
];
const CIRCUITS: Array<[string, string, string[]]> = [
  ['CIRCUITO_CONTRATO', 'Registrar y activar contratos', ['honorarios.contract.manage', 'honorarios.contract.activate']],
  ['CIRCUITO_BOLETA', 'Registrar, verificar y habilitar', ['honorarios.document.register', 'honorarios.sii.validate', 'honorarios.enable']],
  ['CIRCUITO_EXTRA', 'Pago extraordinario: solicitud y dos niveles', ['honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve']],
  ['CIRCUITO_LOTE', 'Lote bancario: generación y dos niveles', ['payroll.bank.generate', 'payroll.bank.review', 'payroll.bank.approve']],
  ['CIRCUITO_FORMATO', 'Configurar y publicar formatos', ['payroll.bank.format.manage', 'payroll.bank.format.publish']],
];
const OPEN_BATCHES = ['BORRADOR', 'PENDIENTE_N1', 'PENDIENTE_N2', 'APROBADO', 'ARCHIVO_GENERADO'];
const PROTECTED_OPERATIONS = ['Crear un lote bancario', 'Reintentar pagos rechazados', 'Enviar un lote a aprobación', 'Aprobar un lote, niveles 1 y 2', 'Generar el archivo bancario', 'Descargar el archivo bancario', 'Registrar la carga al banco'];
const CATEGORIES = ['gdcat_hon_contrato', 'gdcat_hon_boleta', 'gdcat_hon_validacion', 'gdcat_hon_informe', 'gdcat_hon_recepcion', 'gdcat_hon_entregable', 'gdcat_hon_autorizacion'];

/** Las funciones deben poder recaer en personas distintas: se asigna una persona por función, sin repetir. */
export const distinctPersons = (lists: string[][], used: ReadonlySet<string> = new Set()): boolean =>
  !lists.length || lists[0].some((p) => !used.has(p) && distinctPersons(lists.slice(1), new Set([...used, p])));

const item = (area: string, code: string, label: string, ok: boolean, detail: string, action: string, owner: ReadinessItem['owner'] = 'ADMINISTRADOR'): ReadinessItem => ({ area, code, label, status: ok ? 'CUMPLIDO' : 'PENDIENTE', detail, action: ok ? null : action, owner });
const confirm = (area: string, code: string, label: string, detail: string, action: string): ReadinessItem => ({ area, code, label, status: 'POR_CONFIRMAR', detail, action, owner: 'ADMINISTRADOR' });

/** Solo lectura. Informa cantidades, nunca identidades ni datos bancarios. */
export async function paymentReadiness(db: PrismaService, legalEntityId: string, rateAt: (d: Date) => Promise<string | null>, accountIssue: (employeeId: string, day: string) => Promise<string | null>) {
  const day = todayDay(), year = Number(day.slice(0, 4)), onDay = new Date(`${day}T00:00:00.000Z`);
  const [formats, users, auths, config, calendars, categories, params, incompat, contracts, rateNow, rateNext] = await Promise.all([
    db.bankFormat.findMany({ select: { versions: { select: { status: true, technicalSource: true } } } }),
    db.user.findMany({ where: { isActive: true }, select: { personRut: true, employeeId: true, legalEntityScopes: { select: { legalEntityId: true } }, accessRoles: { select: { roleId: true, role: { select: { isActive: true, permissions: { select: { permission: { select: { code: true } } } } } } } } } }),
    db.honMinisterAuthorization.findMany({ where: { legalEntityId, status: 'ACTIVA', validFrom: { lte: onDay }, OR: [{ validTo: null }, { validTo: { gte: onDay } }] }, select: { employeeId: true } }),
    db.honConfig.findUnique({ where: { legalEntityId } }),
    db.calendarYear.findMany({ where: { year: { in: [year, year + 1] } }, select: { year: true } }),
    db.documentCategory.findMany({ where: { id: { in: CATEGORIES }, active: true }, select: { id: true } }),
    db.legalParameter.findMany({ where: { parameterCode: RETENTION_CODE, status: 'APPROVED', isExample: false }, select: { approvedBy: true } }),
    db.roleIncompatibility.findMany({ where: { active: true }, select: { roleAId: true, roleBId: true } }),
    db.honContract.findMany({ where: { legalEntityId, status: 'VIGENTE' }, select: { employeeId: true } }),
    rateAt(onDay), rateAt(new Date(`${year + 1}-01-01T00:00:00.000Z`)),
  ]);
  const people = users.map((u) => {
    const roles = u.accessRoles.filter((a) => a.role.isActive);
    const perms = new Set(roles.flatMap((a) => a.role.permissions.map((p) => p.permission.code)));
    return { rut: u.personRut, employeeId: u.employeeId, perms, roleIds: roles.map((a) => a.roleId), inScope: perms.has(GLOBAL_SCOPE) || u.legalEntityScopes.some((s) => s.legalEntityId === legalEntityId) };
  }).filter((p) => p.rut && p.inScope);
  const holders = (code: string) => [...new Set(people.filter((p) => p.perms.has(code)).map((p) => p.rut!))];

  const enabled = honorariosPaymentsEnabled();
  const published = formats.filter((f) => f.versions.some((v) => v.status === 'VIGENTE'));
  const providers = [...new Set(contracts.map((c) => c.employeeId))];
  let withoutAccount = 0;
  for (const p of providers) if (await accountIssue(p, day)) withoutAccount++;
  const ministerOk = auths.filter((a) => people.some((p) => p.employeeId === a.employeeId && p.perms.has('honorarios.reception'))).length;
  const controlRoles = new Set(people.filter((p) => ['payroll.bank.approve', 'honorarios.enable', 'honorarios.sii.validate'].some((c) => p.perms.has(c))).flatMap((p) => p.roleIds));
  const implementation = params.filter((p) => (p.approvedBy ?? '').startsWith('Carga de implementación')).length;
  const missingYears = [year, year + 1].filter((y) => !calendars.some((c) => c.year === y));

  const items: ReadinessItem[] = [
    item(SWITCH, 'INTERRUPTOR', 'Interruptor de pagos reales', enabled, enabled ? 'Encendido' : 'Apagado: se bloquean la generación, aprobación, archivo y carga de lotes de Honorarios', 'Autorizar por escrito la activación cuando lo demás esté cumplido; el área técnica define HONORARIOS_PAGOS_HABILITADOS=true y reinicia la API'),
    item(FORMAT, 'FORMATO_VIGENTE', 'Formato bancario publicado', published.length > 0, `${published.length} formato(s) publicado(s) de ${formats.length} registrado(s)`, 'Entregar la especificación oficial del banco pagador; una persona la configura y otra la publica'),
    confirm(FORMAT, 'FORMATO_BANCO', 'Archivo aceptado por el banco', 'GPR no puede comprobar que el banco acepte el archivo', 'Validar con el banco un archivo de prueba y conservar su respuesta'),
    ...FUNCTIONS.map(([code, label]) => { const n = holders(code).length; return item(PEOPLE, `PERMISO_${code}`, label, n > 0, `${n} persona(s) con ${code} en esta empresa`, `Designar a la persona y asignarle ${code}; requiere RUN registrado y la empresa asignada`); }),
    item(PEOPLE, 'MINISTROS', 'Ministros de fe en condiciones de emitir', ministerOk > 0, `${auths.length} autorización(es) vigente(s); ${ministerOk} con cuenta vinculada y permiso de recepción`, 'Autorizar al funcionario con su instrumento formal, vincular su cuenta a la ficha y asignarle honorarios.reception'),
    item(TAX, 'TASA_VIGENTE', 'Tasa de retención vigente', !!rateNow, rateNow ? `${rateNow} % vigente hoy` : 'Sin tasa aprobada vigente hoy', 'Registrar la tasa en Parámetros legales'),
    item(TAX, 'TASA_PROXIMA', `Tasa de retención ${year + 1}`, !!rateNext, rateNext ? `${rateNext} % desde el 1 de enero` : 'Sin tasa aprobada', 'Registrar la tasa en Parámetros legales'),
    item(TAX, 'TASA_RATIFICADA', 'Tasas ratificadas por el responsable', params.length > 0 && implementation === 0, `${implementation} de ${params.length} tasa(s) provienen de la carga de implementación`, 'Revisar y ratificar las tasas en Parámetros legales, con su fuente'),
    confirm(TAX, 'CAMBIO_ANIO', 'Criterio de cambio de año', 'GPR exige revisión tributaria en cada caso, pero el criterio no está resuelto', 'Obtener la resolución del asesor tributario para boletas emitidas y pagadas en años distintos'),
    confirm(TAX, 'OFICIO_593', 'Texto original del Oficio SII N.º 593', 'Solo conocido por fuente secundaria', 'Incorporar el oficio original al expediente'),
    item(TAX, 'CALENDARIO', 'Calendario de feriados', !missingYears.length, missingYears.length ? `Falta cargar: ${missingYears.join(', ')}` : `${year} y ${year + 1} cargados`, 'Cargar el calendario de feriados de esos años'),
    item(TAX, 'CONFIG_EMPRESA', 'Calendario de pago de la empresa', !!config, config ? `Día ${config.paymentDay}; inhábil: ${config.nonBusiness}` : 'Sin configurar', 'Guardar la configuración en Configuración y responsables'),
    item(DOCS, 'CATEGORIAS', 'Categorías documentales de Honorarios', categories.length === CATEGORIES.length, `${categories.length} de ${CATEGORIES.length} activas`, 'Reactivar las categorías faltantes en Gestión documental', 'SISTEMA'),
    confirm(DOCS, 'PROCEDIMIENTO_SII', 'Procedimiento de verificación de boletas', 'GPR no consulta al SII: registra la comprobación y su evidencia', 'Aprobar el procedimiento interno y a quién corresponde aplicarlo'),
    item(DOCS, 'CUENTAS', 'Cuenta de pago de los prestadores', withoutAccount === 0, `${providers.length} prestador(es) con contrato vigente; ${withoutAccount} sin cuenta válida`, 'Registrar la cuenta de pago en la ficha de cada prestador'),
    ...CIRCUITS.map(([code, label, perms]) => { const ok = distinctPersons(perms.map(holders)); return item(FLOW, code, label, ok, ok ? 'Puede operar con personas distintas' : 'No hay personas distintas suficientes para cada función', `Designar personas distintas para: ${perms.join(', ')}`); }),
    item(FLOW, 'INCOMPATIBILIDADES', 'Roles incompatibles configurados', incompat.some((r) => controlRoles.has(r.roleAId) || controlRoles.has(r.roleBId)), 'Se revisan los roles que verifican, habilitan o aprueban', 'Aprobar y registrar la matriz de incompatibilidades en Seguridad'),
  ];
  const openBatches = await db.bankBatch.count({ where: { legalEntityId, sourceType: 'HONORARIOS', status: { in: OPEN_BATCHES } } });
  const count = (s: ReadinessStatus) => items.filter((i) => i.status === s).length;
  return {
    paymentsEnabled: enabled, legalEntityId, items,
    bankBlocks: { active: !enabled, cause: enabled ? null : 'Interruptor de pagos reales de Honorarios apagado', operations: PROTECTED_OPERATIONS, openBatches },
    summary: { total: items.length, done: count('CUMPLIDO'), pending: count('PENDIENTE'), toConfirm: count('POR_CONFIRMAR') },
    automatic: [
      'Exigir contrato vigente, boleta validada, informe y recepción conforme antes de habilitar',
      'Separar funciones por RUN y aplicar el alcance por empresa',
      'Calcular fechas de pago, retención y líquido',
      'Excluir del lote a quien no tenga cuenta válida o ya tenga un pago en curso',
      'Comprobar documentos y boleta antes de la aprobación final',
      'Bloquear las transferencias reales mientras el interruptor esté apagado',
    ],
  };
}
