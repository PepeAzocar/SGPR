// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
// Con DOC02_OUT=<carpeta> escribe los formularios entregables (imprimible, rellenable y ejemplo ficticio completado).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFdspoPdf, currentValue, FDSPO_SECTIONS, FDSPO_EXCLUDED, fdspoDtoKeys, fdspoFileName } from './positionFormPdf';
import type { PositionDetail } from './positionPdf';

const raw = (d: ReturnType<typeof buildFdspoPdf>) => d.output();
const pos = {
  id: 'p1', code: 'DEMO-POS-SG-001', title: 'Secretario/a General', status: 'ACTIVE', effectiveFrom: '2026-01-01T00:00:00.000Z', description: 'Dirige la secretaría general.',
  cargo: { code: 'DEMO-GEREG', name: 'Gerente General' }, department: { code: 'DEMO-SECGEN', name: 'Secretaría General' }, parentPosition: null,
  physicalLocation: { code: 'UBI-1', name: 'Casa matriz' }, costCenter: { code: 'CC-100', name: 'Administración' }, budgetAmount: '72000000', budgetPeriodicity: 'ANUAL',
  requirements: { formacion: 'Título profesional universitario', competencias: ['Liderazgo', 'Probidad'] }, versions: [{ version: 16, effectiveDate: '2026-12-01', changeType: 'MODIFICACION' }],
} as unknown as PositionDetail;

/** Ejemplo FICTICIO de formulario completado (datos inventados, identificados como ejemplo en cada página). */
export const FDSPO_EXAMPLE: Record<string, string> = {
  empresa: 'Empresa de Demostración GPR SpA (ficticia) · RUT 76.000.000-0', solicitudNumero: 'SOL-2026-0042', fechaSolicitud: '2026-12-02', unidadSolicitante: 'Gerencia General',
  code: 'DEMO-POS-AN-010', title: 'Analista de Gestión de Personas', cargoId: 'DEMO-ANALISTA - Analista', positionTypeId: 'DEMO-PERMANENTE - Permanente', occupationalFamilyId: 'DEMO-ADM - Administración',
  responsibilityLevelId: 'DEMO-R3 - Profesional', gradeId: '', classificationOverrideReason: '',
  description: 'Propósito: apoyar la gestión de personas de la empresa.\nFunciones: 1) mantener los registros de dotación; 2) preparar informes mensuales; 3) apoyar los procesos de selección.\nResponsabilidades: exactitud de la información y confidencialidad de los datos personales.',
  departmentId: 'DEMO-GP - Gestión de Personas', parentPositionId: 'DEMO-POS-JGP-001 - Jefatura de Gestión de Personas', establishmentId: 'DEMO-SEDE - Sede central', workplaceId: 'DEMO-SEDE - Sede central',
  physicalLocationId: 'DEMO-UBI-2 - Oficina 204, Av. Ficticia 123', costCenterId: 'DEMO-CC-200 - Gestión de Personas', costCenterAllocations: 'DEMO-CC-200 100 %',
  formacion: 'Título profesional de una carrera de al menos 8 semestres', professionalRequirements: 'DEMO-PR-ING - Ingeniero/a Comercial (obligatoria)', experienciaMinimaMeses: '24', habilitaciones: '',
  certificaciones: 'Excel avanzado; Ley de protección de datos personales', otros: '', competencias: 'Orientación al servicio; Trabajo en equipo; Análisis de información', sectorProfileId: '',
  occupancyMode: 'Individual', authorizedSlots: '1', authorizedWeeklyHours: '44', referenceWeeklyHours: '44', workdayModalityId: 'DEMO-JC - Jornada completa', laborRegimeIds: 'CT - Código del Trabajo',
  salaryBandId: 'DEMO-B3 - Banda profesional', budgetAmount: '$ 21.600.000', budgetPeriodicity: 'Anual', budgetStatusId: 'DEMO-FIN - Financiada', adminStatusId: 'DEMO-VIG - Vigente',
  effectiveFrom: '2026-12-02', effectiveTo: '', reason: 'Aumento de la dotación aprobado en el presupuesto 2026 para fortalecer la gestión de personas.',
  solicitante_nombre: 'María Ejemplo Ficticia', solicitante_cargo: 'Jefa de Gestión de Personas', solicitante_run: '11.111.111-1', solicitante_fecha: '2026-12-02', solicitante_firma: '(firma ficticia)',
  valTecnica_nombre: 'Pedro Ejemplo Ficticio', valTecnica_cargo: 'Analista de Organización', valTecnica_run: '22.222.222-2', valTecnica_fecha: '2026-12-02', valTecnica_firma: '(firma ficticia)',
  valPresupuesto_nombre: 'Ana Ejemplo Ficticia', valPresupuesto_cargo: 'Jefa de Finanzas', valPresupuesto_run: '33.333.333-3', valPresupuesto_fecha: '2026-12-02', valPresupuesto_firma: '(firma ficticia)',
  autoridad_nombre: 'Juan Ejemplo Ficticio', autoridad_cargo: 'Gerente General', autoridad_run: '44.444.444-4', autoridad_fecha: '2026-12-02', autoridad_firma: '(firma ficticia) · Resolución N° 42 de 2026-12-02',
};

describe('DOC-02 formulario FDSPO', () => {
  it('cubre los campos del mantenedor y no duplica claves', () => {
    const keys = fdspoDtoKeys();
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ['code', 'title', 'description', 'departmentId', 'parentPositionId', 'physicalLocationId', 'costCenterId', 'budgetAmount', 'effectiveFrom', 'reason', 'requirements.competencias']) expect(keys).toContain(k);
    expect(Object.keys(FDSPO_EXCLUDED)).toContain('originDocumentId');
  });
  it('la versión rellenable tiene campos de formulario; la imprimible no', () => {
    const fill = raw(buildFdspoPdf({ movement: 'CREACION', fillable: true }));
    const print = raw(buildFdspoPdf({ movement: 'CREACION', fillable: false }));
    expect(fill).toContain('/AcroForm'); expect(fill).toContain('/FT /Tx');
    expect(print).not.toContain('/FT /Tx');
    for (const d of [fill, print]) { expect(d).toContain('FDSPO v1.0'); expect(d).toContain('no es la ficha oficial'); expect(d).not.toContain('CODIGO DE VERIFICACION'); }
  });
  it('modificación precargada con la información autorizada de la versión de referencia', () => {
    const d = raw(buildFdspoPdf({ movement: 'MODIFICACION', fillable: true, position: pos, referenceVersion: 16 }));
    expect(d).toContain('versi\\363n 16'.replace('\\363', 'ó').normalize()) ;
    expect(currentValue(pos, 'parentPositionId')).toContain('Sin superior');
    expect(currentValue(pos, 'cargoId')).toBe('DEMO-GEREG - Gerente General');
    expect(currentValue(pos, 'competencias')).toBe('Liderazgo; Probidad');
  });
  it('supresión identifica las dependencias relevantes', () => {
    const d = raw(buildFdspoPdf({ movement: 'SUPRESION', fillable: false, position: pos, referenceVersion: 16, dependencies: ['Posición subordinada activa DEMO-X'] }));
    expect(d).toContain('DEMO-X');
  });
  it('escribe los formularios entregables (opcional)', () => {
    const out = process.env.DOC02_OUT;
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    const company = { legalName: 'Empresa de Demostración GPR SpA (ficticia)', rut: '76.000.000-0' };
    for (const o of [{ movement: 'CREACION' as const, fillable: false }, { movement: 'CREACION' as const, fillable: true }, { movement: 'MODIFICACION' as const, fillable: true, position: pos, referenceVersion: 16 }, { movement: 'SUPRESION' as const, fillable: false, position: pos, referenceVersion: 16 }]) {
      fs.writeFileSync(path.join(out, fdspoFileName(o)), Buffer.from(buildFdspoPdf({ ...o, company }).output('arraybuffer')));
    }
    const ex = { movement: 'CREACION' as const, fillable: false, company, example: FDSPO_EXAMPLE };
    fs.writeFileSync(path.join(out, fdspoFileName(ex)), Buffer.from(buildFdspoPdf(ex).output('arraybuffer')));
    expect(FDSPO_SECTIONS.length).toBeGreaterThan(5);
  });
});
