import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { dirname, join, resolve, sep } from 'node:path';
import { openStored, sealStored } from '../common/security/file-crypto.js';

/**
 * LM-1 — Almacenamiento privado de respaldos (fuera de cualquier directorio público de la web
 * y de la API). Directorio configurable con PRIVATE_STORAGE_DIR; por defecto
 * <repositorio>/ALMACENAMIENTO_PRIVADO (excluido del control de versiones). Solo se accede a los
 * archivos a través de la API, con permiso y auditoría.
 */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED: Array<{ mime: string; ext: string[]; magic: (b: Buffer) => boolean }> = [
  { mime: 'application/pdf', ext: ['.pdf'], magic: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: ['.png'], magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: ['.jpg', '.jpeg'], magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];

export function storageRoot() {
  return resolve(process.env.PRIVATE_STORAGE_DIR ?? join(process.cwd(), '..', '..', 'ALMACENAMIENTO_PRIVADO'));
}

/** Valida tamaño, extensión y contenido real (firma del archivo), no solo el tipo declarado. */
export function validateFile(file: { originalname: string; size: number; buffer: Buffer } | undefined) {
  if (!file?.buffer?.length) throw new BadRequestException('Adjunte un archivo');
  if (file.size > MAX_DOCUMENT_BYTES) throw new BadRequestException('El archivo supera el máximo de 10 MB');
  const name = file.originalname.toLowerCase();
  const kind = ALLOWED.find((a) => a.magic(file.buffer));
  if (!kind) throw new BadRequestException('Formato no permitido: solo PDF, JPG o PNG (se verifica el contenido del archivo)');
  if (!kind.ext.some((e) => name.endsWith(e))) throw new BadRequestException(`La extensión del archivo no corresponde a su contenido (${kind.mime})`);
  return { mime: kind.mime, sha256: createHash('sha256').update(file.buffer).digest('hex') };
}

export function saveFile(area: string, buffer: Buffer) {
  const now = new Date();
  const key = `${area}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`;
  const path = pathOf(key);
  mkdirSync(dirname(path), { recursive: true });
  // Cifrado en reposo cuando la clave de almacenamiento está configurada (ver common/security/file-crypto).
  writeFileSync(path, sealStored(buffer), { flag: 'wx' });
  return key;
}

function pathOf(key: string) {
  const root = storageRoot();
  const path = resolve(root, key);
  if (!path.startsWith(root + sep)) throw new BadRequestException('Ruta de almacenamiento inválida');
  return path;
}

export function openFile(key: string) {
  const path = pathOf(key);
  if (!existsSync(path)) throw new NotFoundException('El archivo del documento no está disponible en el almacenamiento');
  const raw = readFileSync(path);
  // Los archivos cifrados se descifran en memoria; los históricos en claro se transmiten como siempre.
  return raw.subarray(0, 8).toString('latin1') === 'GPRENC01' ? Readable.from(openStored(raw)) : createReadStream(path);
}

/** GPR-GD: contenido completo de un archivo almacenado (para verificar su SHA-256 antes de entregarlo). */
export function readStoredFile(key: string): Buffer {
  const path = pathOf(key);
  if (!existsSync(path)) throw new NotFoundException('El archivo del documento no está disponible en el almacenamiento');
  return openStored(readFileSync(path));
}

export const sha256Of = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
