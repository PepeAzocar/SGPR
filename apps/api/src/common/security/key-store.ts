import { readFileSync } from 'node:fs';
import { hkdfSync } from 'node:crypto';

/**
 * Almacén de claves fuera del repositorio. Si GPR_KEY_FILE apunta a un archivo JSON (fuera de la
 * carpeta del proyecto), las claves se leen de allí; si no, de variables de entorno. Una clave ausente
 * devuelve null: cada uso decide si opera sin cifrado (compatibilidad) o se rechaza (datos nuevos).
 */
type KeyName = 'storage' | 'backup' | 'bank';
const ENV: Record<KeyName, string> = { storage: 'GPR_STORAGE_KEY', backup: 'GPR_BACKUP_KEY', bank: 'GPR_BANK_KEY' };
let cache: Record<string, string> | null = null;

function fileKeys(): Record<string, string> {
  if (cache) return cache;
  const path = process.env.GPR_KEY_FILE;
  cache = {};
  if (path) {
    try { cache = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>; } catch { throw new Error('GPR_KEY_FILE no es legible o no es JSON válido'); }
  }
  return cache;
}

export function keyMaterial(name: KeyName): string | null {
  const v = fileKeys()[name] ?? process.env[ENV[name]];
  if (!v) return null;
  if (v.length < 32) throw new Error(`La clave ${name} es demasiado corta`);
  return v;
}

/** Clave AES-256 derivada para un uso específico (separa usos aunque compartan material). */
export function derivedKey(name: KeyName, purpose: string): Buffer | null {
  const m = keyMaterial(name);
  return m ? Buffer.from(hkdfSync('sha256', m, `gpr-${name}`, purpose, 32)) : null;
}

/** Solo para pruebas: olvida las claves cacheadas. */
export const resetKeyCache = () => { cache = null; };
