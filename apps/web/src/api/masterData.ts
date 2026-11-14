import { useEffect, useState } from 'react';
import { api } from './client';

/** MNT-01 — Registro de mantenedores con las operaciones que el usuario puede ejercer (calculadas por la API). */
export type MdOp = 'view' | 'create' | 'update' | 'delete' | 'status' | 'import' | 'export';
export interface MdMaintainer {
  key: string; label: string; category: string; categoryLabel: string; dataClass: 'CATALOGO' | 'LEGAL' | 'CONFIGURACION'; resource: string;
  sensitive: boolean; deleteMode: 'endpoint' | 'generic' | 'org'; deleteDeactivates: boolean; importable: boolean; route: string | null;
  can: Record<MdOp, boolean>; permisos: Record<MdOp, string>;
}
export interface MdRegistry { categories: Array<{ key: string; label: string; order: number; description: string }>; maintainers: MdMaintainer[] }

let cache: Promise<MdRegistry> | null = null;
let cachedFor = '';
/** El registro depende del usuario: se vuelve a pedir si cambia la sesión. */
export function loadRegistry(force = false): Promise<MdRegistry> {
  const who = localStorage.getItem('gpr_user') ?? '';
  if (force || !cache || who !== cachedFor) {
    cachedFor = who;
    cache = api.get<MdRegistry>('/master-data/registry').catch((e) => { cache = null; throw e; });
  }
  return cache;
}

/** Mantenedor que corresponde a un recurso HTTP (sin parámetros de consulta). */
export function findByResource(reg: MdRegistry | null, resource: string): MdMaintainer | null {
  if (!reg) return null;
  const r = '/' + resource.split('?')[0].replace(/^\//, '');
  return reg.maintainers.find((m) => m.resource === r) ?? null;
}

export function useMasterRegistry() {
  const [reg, setReg] = useState<MdRegistry | null>(null);
  useEffect(() => { let alive = true; loadRegistry().then((r) => { if (alive) setReg(r); }).catch(() => { if (alive) setReg({ categories: [], maintainers: [] }); }); return () => { alive = false; }; }, []);
  return reg;
}

export function useMaintainerFor(resource: string | null | undefined) {
  const reg = useMasterRegistry();
  return { loaded: reg !== null, def: resource ? findByResource(reg, resource) : null };
}

/** Pantalla donde vive cada mantenedor (el mismo componente se alcanza desde su menú original y desde Parámetros). */
const CATALOG_TABS: Record<string, string> = {
  'afp-entities': 'afp', 'health-institutions': 'health', mutualities: 'mutuality', ccafs: 'ccaf', 'labor-regimes': 'laborRegimes', 'contract-types': 'contractTypes',
  'staff-categories': 'staffCategories', 'event-types': 'eventTypes', 'event-reasons': 'eventReasons', banks: 'banks', 'bank-account-types': 'bankAccountTypes',
  'payment-methods': 'paymentMethods', 'address-types': 'addressTypes', 'phone-types': 'phoneTypes', 'contract-annex-types': 'annexTypes',
  'economic-indicators': 'indicators', 'tax-brackets': 'brackets',
};
const GEO_TABS: Record<string, string> = { countries: 'countries', regions: 'regions', communes: 'communes', nationalities: 'nationalities' };
const APS_TABS: Record<string, string> = {
  'aps-employee-categories': 'categories', 'aps-professions': 'professions', 'aps-facility-types': 'facilityTypes', 'aps-health-services': 'healthServices',
  'aps-health-facilities': 'facilities', 'aps-labor-institutions': 'laborInstitutions', 'education-institution-types': 'institutionTypes', 'education-institutions': 'institutions',
  'education-types': 'educationTypes', 'aps-training-types': 'trainingTypes', 'aps-training-technical-levels': 'technicalLevels', 'aps-training-evaluation-levels': 'evaluationLevels',
  'aps-training-duration-rules': 'durationRules',
};
const PROFESSION_TABS: Record<string, string> = { 'pos.PROFESSION': 'profession', 'pos.PROFESSIONAL_SPECIALTY': 'specialty', 'pos.PROFESSIONAL_REQUIREMENT': 'requirement' };

export function screenOf(m: MdMaintainer): string {
  if (PROFESSION_TABS[m.key]) return `/professions?tab=${PROFESSION_TABS[m.key]}`;
  if (m.key.startsWith('pos.')) return `/position-catalogs?tab=${m.key.slice(4)}`;
  if (CATALOG_TABS[m.key]) return `/catalogs?tab=${CATALOG_TABS[m.key]}`;
  if (GEO_TABS[m.key]) return `/geo-catalogs?tab=${GEO_TABS[m.key]}`;
  if (APS_TABS[m.key]) return `/aps-catalogs?tab=${APS_TABS[m.key]}`;
  return m.route ?? '/system-parameters';
}

/** Pestaña inicial desde ?tab= (acceso directo desde Parámetros del sistema). */
export function initialTab<T extends string>(fallback: T, allowed?: readonly string[]): T {
  const t = new URLSearchParams(window.location.search).get('tab');
  return (t && (!allowed || allowed.includes(t)) ? t : fallback) as T;
}

export function downloadBase64(base64: string, fileName: string, mime: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
