/**
 * SEG-CIERRE: permisos de aprobación y control económico. Ningún rol legado (ADMIN ni RRHH) los
 * obtiene implícitamente: se ejercen solo con un rol RBAC asignado explícitamente por OTRO
 * administrador, y quedan sujetos a la matriz de roles incompatibles y a la segregación por persona.
 * Las facultades administrativas (configurar, mantener, consultar) del ADMIN no cambian.
 */
export const APPROVAL_PERMISSIONS: ReadonlySet<string> = new Set([
  'payroll.correction.review', 'payroll.correction.approve', 'payroll.correction.close',
  'payroll.regularization.review', 'payroll.regularization.approve',
  'payroll.payments.authorize',
  'payroll.bank.generate', 'payroll.bank.review', 'payroll.bank.approve', 'payroll.bank.download', 'payroll.bank.reconcile', 'payroll.bank.sensitive', 'payroll.bank.format.publish',
  'payroll.extra.review', 'payroll.extra.approve', 'payroll.extra.impute',
  'honorarios.contract.activate', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.review', 'honorarios.extra.approve',
  'payroll.tax.review', 'payroll.tax.approve', 'payroll.tax.issue', 'payroll.tax.design.publish',
  'medical_leaves.economic.approve', 'medical_leaves.economic.reverse', 'medical_leaves.payer_resolution',
  'vacations.adjust.approve', 'vacations.review',
  'signature.approve',
  'judicial.verify', 'judicial.approve', 'judicial.payment.review', 'judicial.payment.authorize', 'judicial.payment.register', 'judicial.legal.review', 'judicial.sensitive',
  'finiquito.legal.validate', 'finiquito.approve.l1', 'finiquito.approve.l2', 'finiquito.approve.finance', 'finiquito.ratify', 'finiquito.payment.review', 'finiquito.payment.authorize', 'finiquito.payment.register',
  'privacy.dsr.approve', 'people.bank.reveal', 'payroll.books.approve', 'payroll.books.review', 'payroll.previred.authorize',
  'family_allowance.approve',
  // ACUM-01: aprobar o rechazar una versión de acumulador (segregación respecto de quien la preparó).
  'payroll.accumulators.approve',
  // DOC-01: revisar y aprobar versiones de posiciones organizacionales (segregación respecto de quien las registra).
  'positions.review', 'positions.approve',
  // CONTAB-01: declarar un preasiento listo para contabilizar es un control económico.
  'accounting.journal.review', 'accounting.journal.validate',
  'requests.review', 'requests.team.review',
  // SEG-CRIT: el alcance global de nómina es un privilegio explícito (nunca implícito por rol legado).
  'payroll.scope.global',
  // APS-01: experiencia (Bienios) y carrera funcionaria APS: validaciones, reconocimientos, aprobaciones y control económico.
  'people.experience.certify', 'people.experience.approve',
  'aps.training.validate', 'aps.training.recognize', 'aps.category.validate', 'aps.category.approve', 'aps.level.propose', 'aps.level.approve',
  'aps.matrix.validate', 'aps.matrix.approve.l1', 'aps.matrix.approve.l2', 'aps.salary.approve', 'aps.remuneration.control',
]);

interface Holder { role?: string | null; permissions?: string[] | null }

/** Permiso efectivo: las aprobaciones exigen asignación explícita; lo demás conserva la compatibilidad ADMIN. */
export function hasEffectivePermission(user: Holder | null | undefined, code: string): boolean {
  if (!user) return false;
  if ((user.permissions ?? []).includes(code)) return true;
  return !APPROVAL_PERMISSIONS.has(code) && user.role === 'ADMIN';
}
