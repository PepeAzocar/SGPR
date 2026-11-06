/**
 * SEG-USR — Política de contraseña inicial segura. bcrypt solo considera los primeros 72 bytes,
 * por eso se limita el largo en bytes (una contraseña más larga se truncaría en silencio).
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 72;

const COMMON = ['password', 'contrasena', 'contraseña', '123456', 'qwerty', 'admin', 'gpr', 'clave', 'welcome', 'bienvenido'];

/** Devuelve la lista de incumplimientos (vacía si la contraseña es aceptable). */
export function passwordPolicyViolations(password: string, email?: string): string[] {
  const issues: string[] = [];
  if (typeof password !== 'string' || !password.length) return ['La contraseña es obligatoria'];
  if (password.length < PASSWORD_MIN_LENGTH) issues.push(`Debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`);
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) issues.push(`No puede superar ${PASSWORD_MAX_BYTES} bytes`);
  if (!/[a-z]/.test(password)) issues.push('Debe incluir una letra minúscula');
  if (!/[A-Z]/.test(password)) issues.push('Debe incluir una letra mayúscula');
  if (!/[0-9]/.test(password)) issues.push('Debe incluir un número');
  if (!/[^A-Za-z0-9]/.test(password)) issues.push('Debe incluir un símbolo');
  if (/\s/.test(password)) issues.push('No puede contener espacios');
  if (/(.)\1\1\1/.test(password)) issues.push('No puede repetir el mismo carácter cuatro veces seguidas');
  const lower = password.toLowerCase();
  const local = (email ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 3 && lower.includes(local)) issues.push('No puede contener el identificador de acceso');
  if (COMMON.some((w) => lower.includes(w))) issues.push('No puede contener palabras de uso común (password, admin, 123456, …)');
  return issues;
}
