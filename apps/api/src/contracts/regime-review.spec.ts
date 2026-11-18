import { describe, expect, it } from 'vitest';
import { reviewHiring, type ReviewInput, type ReviewModality, type ReviewRule } from './regime-review.js';

const rule = (r: Partial<ReviewRule> & Pick<ReviewRule, 'code' | 'kind'>): ReviewRule => ({
  valueMin: null, valueMax: null, categories: [], employerNatures: [], validFrom: null, validTo: null, validationStatus: 'VERIFICADO_TEXTO', description: r.code, source: 'fuente', ...r,
});
const modality = (m: Partial<ReviewModality> & Pick<ReviewModality, 'code'>): ReviewModality => ({
  name: m.code, employerNatures: [], requiresEndDate: false, requiresReplacement: false, causeOptions: [], durationNote: null, staffingShareMaxPct: null, validationStatus: 'VERIFICADO_TEXTO', source: 'fuente', ...m,
});
const base = (over: Partial<ReviewInput>): ReviewInput => ({
  profile: { code: 'ED', name: 'Estatuto Docente', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: ['MUNICIPALIDAD', 'SLEP', 'PARTICULAR_SUBVENCIONADO'] },
  employerNature: 'MUNICIPALIDAD', modality: null, modalitiesForEmployer: 2, rules: [], fields: [], requirements: [], data: {}, ...over,
});
const ED_RULES = [rule({ code: 'JORNADA_MAX_44', kind: 'MAX_WEEKLY_HOURS', valueMax: 44 }), rule({ code: 'AULA', kind: 'MAX_TEACHING_HOURS_PER_44', valueMax: 28.5 })];
const CONTRATA = modality({ code: 'CONTRATA', name: 'Contrata', employerNatures: ['MUNICIPALIDAD', 'SLEP'], requiresEndDate: true, causeOptions: ['TRANSITORIA', 'REEMPLAZO_TITULAR'], staffingShareMaxPct: 20 });

describe('MREG — revisión por régimen', () => {
  it('Docente municipal: contrata exige causal, término y respeta 44 h y la docencia de aula proporcional', () => {
    const r = reviewHiring(base({ modality: CONTRATA, rules: ED_RULES, data: { startDate: '2027-03-01', weeklyHours: 30, teachingHours: 20 } }));
    expect(r.errors).toEqual(expect.arrayContaining([expect.stringMatching(/fecha de término/), expect.stringMatching(/causal/), expect.stringMatching(/docencia de aula máxima es 19.43/)]));
    expect(r.warnings.some((w) => /registre la dotación vigente.*tope de 20%/.test(w))).toBe(true);
    expect(r).toMatchObject({ regimeStatus: 'EN_PREPARACION', recordStatus: 'REGISTRO_INCOMPLETO', formalizable: false });
    const ok = reviewHiring(base({ modality: CONTRATA, rules: ED_RULES, data: { startDate: '2027-03-01', endDate: '2027-12-31', weeklyHours: 44, teachingHours: 28.5, cause: 'TRANSITORIA' } }));
    expect(ok.errors).toEqual([]);
    expect(ok.formalizable).toBe(false); // régimen preparado: nunca se formaliza
  });

  it('Docente: la contrata no corresponde a un particular subvencionado; sin naturaleza no hay normativa', () => {
    expect(reviewHiring(base({ employerNature: 'PARTICULAR_SUBVENCIONADO', modality: CONTRATA, data: { cause: 'TRANSITORIA', endDate: '2027-12-31' } })).errors[0]).toMatch(/no corresponde a un empleador de naturaleza PARTICULAR_SUBVENCIONADO/);
    expect(reviewHiring(base({ employerNature: null })).errors[0]).toMatch(/naturaleza jurídica del empleador/);
    expect(reviewHiring(base({ employerNature: 'PRIVADO' })).errors[0]).toMatch(/no se aplica a un empleador de naturaleza PRIVADO/);
  });

  it('Docente particular: reemplazo exige docente reemplazado y causa', () => {
    const rep = modality({ code: 'REEMPLAZO', requiresReplacement: true, employerNatures: ['PARTICULAR_SUBVENCIONADO'] });
    const r = reviewHiring(base({ employerNature: 'PARTICULAR_SUBVENCIONADO', modality: rep }));
    expect(r.errors).toEqual(expect.arrayContaining([expect.stringMatching(/persona reemplazada/), expect.stringMatching(/causa de la ausencia/)]));
  });

  it('APS: categorías D–F con jornada parcial bajo 22 h; nivel 1–15; la categoría C no tiene mínimo', () => {
    const rules = [rule({ code: 'MAX', kind: 'MAX_WEEKLY_HOURS', valueMax: 44 }), rule({ code: 'MIN', kind: 'MIN_PART_TIME_HOURS', valueMin: 22, categories: ['D', 'E', 'F'] }), rule({ code: 'NIV', kind: 'LEVEL_RANGE', valueMin: 1, valueMax: 15 })];
    const aps = (d: ReviewInput['data']) => reviewHiring(base({ profile: { code: 'APS', name: 'APS', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: [] }, modality: modality({ code: 'INDEFINIDO' }), rules, data: d }));
    expect(aps({ weeklyHours: 20, apsCategoryCode: 'D', level: 16 }).errors).toEqual(expect.arrayContaining([expect.stringMatching(/20 horas son menos de 22/), expect.stringMatching(/nivel 16 está fuera del rango 1–15/)]));
    expect(aps({ weeklyHours: 20, apsCategoryCode: 'C', level: 15 }).errors).toEqual([]);
    expect(aps({ weeklyHours: 45, apsCategoryCode: 'A', level: 1 }).errors[0]).toMatch(/45 horas exceden 44/);
  });

  it('APS reemplazo: causa legal y sin exceder la vigencia del contrato del reemplazado', () => {
    const rep = modality({ code: 'REEMPLAZO', requiresReplacement: true, causeOptions: ['IMPEDIMENTO', 'ENFERMEDAD', 'AUSENCIA_AUTORIZADA'] });
    const r = reviewHiring(base({ profile: { code: 'APS', name: 'APS', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: [] }, modality: rep,
      data: { replacedContractId: 'k', replacedEndDate: '2027-06-30', endDate: '2027-08-31', absenceCause: 'VACACIONES' } }));
    expect(r.errors).toEqual(expect.arrayContaining([expect.stringMatching(/la causa debe ser IMPEDIMENTO, ENFERMEDAD, AUSENCIA_AUTORIZADA/), expect.stringMatching(/vigencia del contrato del reemplazado \(2027-06-30\)/)]));
  });

  it('Asistentes: una regla pendiente de validación advierte pero no bloquea; los requisitos pendientes dejan el registro incompleto', () => {
    const r = reviewHiring(base({
      profile: { code: 'AE', name: 'Asistentes 19.464', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: ['MUNICIPALIDAD'] },
      modality: modality({ code: 'INDEFINIDO', validationStatus: 'PENDIENTE_VALIDACION' }),
      rules: [rule({ code: 'J42', kind: 'MAX_WEEKLY_HOURS', valueMax: 42, validFrom: '2026-04-26', validTo: '2028-04-25', validationStatus: 'PENDIENTE_VALIDACION' })],
      requirements: [{ code: 'IDONEIDAD_PSICOLOGICA', label: 'Idoneidad', kind: 'DOCUMENTO', modalityCode: null, employerNatures: [], source: 'L19464' }],
      data: { startDate: '2027-01-01', weeklyHours: 44 },
    }));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/pendiente de validación jurídica/), expect.stringMatching(/44 horas exceden 42.*pendiente de validación/)]));
    expect(r.pendingRequirements.map((q) => q.code)).toEqual(['IDONEIDAD_PSICOLOGICA']);
    expect(r.recordStatus).toBe('REGISTRO_INCOMPLETO');
    const done = reviewHiring(base({ profile: { code: 'AE', name: 'x', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: [] }, modality: modality({ code: 'INDEFINIDO' }),
      requirements: [{ code: 'IDONEIDAD_PSICOLOGICA', label: 'Idoneidad', kind: 'DOCUMENTO', modalityCode: null, employerNatures: [], source: 'L19464' }], data: { requirementChecks: { IDONEIDAD_PSICOLOGICA: true } } }));
    expect(done.pendingRequirements).toEqual([]);
  });

  it('campos obligatorios configurados y configuración pendiente; CT operativo completo es formalizable', () => {
    const fields = [{ fieldCode: 'CARGO_POSICION', label: 'Cargo y posición', requirement: 'OBLIGATORIO' }, { fieldCode: 'DOTACION', label: 'Dotación', requirement: 'POR_DEFINIR' }, { fieldCode: 'EMPLEADOR', label: 'Empleador', requirement: 'OBLIGATORIO' }];
    const r = reviewHiring(base({ modality: modality({ code: 'TITULAR' }), fields }));
    expect(r.missingFields).toEqual(['Cargo y posición']);
    expect(r.pendingConfiguration).toEqual(['Dotación']);
    const ct = reviewHiring(base({ profile: { code: 'CT', name: 'CT', hiringStatus: 'OPERATIVO', blockedMessage: null, employerNatures: [] }, employerNature: null, modality: modality({ code: 'INDEFINIDO' }), fields, data: { positionId: 'p' } }));
    expect(ct).toMatchObject({ regimeStatus: 'OPERATIVA', recordStatus: 'REGISTRO_COMPLETO', formalizable: true, errors: [] });
  });

  it('parámetros con vigencia: se aplica el vigente a la fecha de inicio', () => {
    const rules = [rule({ code: 'J44', kind: 'MAX_WEEKLY_HOURS', valueMax: 44, validTo: '2026-04-25' }), rule({ code: 'J42', kind: 'MAX_WEEKLY_HOURS', valueMax: 42, validFrom: '2026-04-26' })];
    const at = (startDate: string) => reviewHiring(base({ profile: { code: 'CT', name: 'CT', hiringStatus: 'OPERATIVO', blockedMessage: null, employerNatures: [] }, modality: modality({ code: 'INDEFINIDO' }), rules, data: { startDate, weeklyHours: 43 } }));
    expect(at('2026-01-01').errors).toEqual([]);
    expect(at('2026-05-01').errors[0]).toMatch(/43 horas exceden 42/);
  });

  it('MREG-06 dotación: APS plazo fijo bloquea sobre el 20%; Docente contrata advierte (la ley admite excepciones); sin dotación informa', () => {
    const apsPf = modality({ code: 'PLAZO_FIJO', name: 'Plazo fijo', requiresEndDate: true, staffingShareMaxPct: 20, staffingShareBlocking: true });
    const aps = (staffing: ReviewInput['staffing']) => reviewHiring(base({ profile: { code: 'APS', name: 'APS', hiringStatus: 'PREPARADO', blockedMessage: null, employerNatures: [] }, modality: apsPf, staffing, data: { weeklyHours: 44, startDate: '2027-03-01', endDate: '2027-12-31' } }));
    const over = aps({ totalHours: 400, usedHours: 44, reference: 'Decreto 1/2027' });
    expect(over.errors.some((e) => /88 de 400 horas.*22.0%.*exceden el tope de 20%/.test(e))).toBe(true);
    expect(over.findings.find((f) => /exceden el tope/.test(f.text))).toMatchObject({ level: 'REGLA_VERIFICADA', blocking: true });
    expect(aps({ totalHours: 1000, usedHours: 44, reference: 'D' }).errors).toEqual([]);
    expect(aps(null).warnings.some((w) => /registre la dotación vigente/.test(w))).toBe(true);
    const ed = reviewHiring(base({ modality: { ...CONTRATA, staffingShareBlocking: false }, staffing: { totalHours: 100, usedHours: 20, reference: 'Dotación 2027' }, data: { weeklyHours: 10, endDate: '2027-12-31', cause: 'TRANSITORIA' } }));
    expect(ed.errors).toEqual([]);
    expect(ed.findings.find((f) => /exceden el tope/.test(f.text))).toMatchObject({ level: 'ADVERTENCIA', blocking: false });
  });

  it('MREG-06 hallazgos clasificados: regla verificada, pendiente de validación, requisito obligatorio y condicional', () => {
    const r = reviewHiring(base({
      modality: modality({ code: 'CONTRATA', employerNatures: ['MUNICIPALIDAD'], validationStatus: 'PENDIENTE_VALIDACION' }),
      rules: [rule({ code: 'J', kind: 'MAX_WEEKLY_HOURS', valueMax: 44 })],
      fields: [{ fieldCode: 'CARGO_POSICION', label: 'Cargo y posición', requirement: 'OBLIGATORIO' }],
      requirements: [
        { code: 'GEN', label: 'Requisito general', kind: 'DOCUMENTO', modalityCode: null, employerNatures: [], source: 'S' },
        { code: 'SEL', label: 'Selección contrata', kind: 'PROCEDIMIENTO', modalityCode: 'CONTRATA', employerNatures: [], source: 'S' },
      ],
      data: { weeklyHours: 45 },
    }));
    const lv = (l: string) => r.findings.filter((f) => f.level === l).map((f) => f.blocking);
    expect(lv('REGLA_VERIFICADA')).toEqual([true]);
    expect(lv('REGLA_PENDIENTE_VALIDACION')).toEqual([false]);
    expect(lv('REQUISITO_OBLIGATORIO')).toEqual([true, true]); // datos obligatorios + requisito general
    expect(lv('REQUISITO_CONDICIONAL')).toEqual([true]);
    expect(r.formalizable).toBe(false);
  });
});
