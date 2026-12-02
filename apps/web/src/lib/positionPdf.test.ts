// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src/lib
import { describe, expect, it } from 'vitest';
import { buildPositionPdf, type PositionDetail } from './positionPdf';

const text = (doc: ReturnType<typeof buildPositionPdf>) => {
  const out: string[] = [];
  for (let p = 1; p <= doc.getNumberOfPages(); p++) out.push(((doc.internal as unknown as { pages: string[][] }).pages[p] ?? []).join('\n'));
  return out.join('\n');
};
const base = { id: 'p1', code: 'DEMO-POS-SG-001', title: 'Secretario/a General', status: 'ACTIVE', effectiveFrom: '2026-11-30T00:00:00.000Z' } as unknown as PositionDetail;

describe('POS-RAIZ ficha PDF de la posición', () => {
  it('sin superior muestra «Sin superior - Posición raíz» y no «No informado»', () => {
    const t = text(buildPositionPdf({ ...base, parentPosition: null }, { issuedAt: new Date(2026, 11, 1, 10, 0) }));
    expect(t).toContain('Sin superior - Posici');
    const line = t.split('\n').find((l) => l.includes('Sin superior'));
    expect(line).toBeTruthy();
  });
  it('con superior muestra su código y denominación', () => {
    const t = text(buildPositionPdf({ ...base, parentPosition: { code: 'DEMO-POS-SUP', title: 'Jefatura' } }, { issuedAt: new Date(2026, 11, 1, 10, 0) }));
    expect(t).toContain('DEMO-POS-SUP Jefatura');
    expect(t).not.toContain('Sin superior');
  });
});

import { cargoCompetencyGroups, fixed } from './positionPdf';
const full = {
  ...base, legalEntity: { code: 'E1', name: 'Empresa Uno' }, versions: [{ version: 15, effectiveDate: '2026-12-01T00:00:00.000Z', changeType: 'MODIFICACION' }],
  physicalLocation: { code: 'UBI-1', name: 'Casa matriz', attributes: { direccion: 'Pasaje El Ruil 2631', comuna: 'Puente Alto' } },
  establishment: { code: 'EST-1', name: 'Sede' }, workplace: { code: 'LUG-1', name: 'Oficina' },
  occupationalFamily: { code: 'F-POS', name: 'Familia posición' }, responsibilityLevel: { code: 'R-1', name: 'Nivel uno' },
  cargo: { code: 'C-1', name: 'Cargo', occupationalFamily: { code: 'F-CAR', name: 'Familia cargo' }, responsibilityLevel: { code: 'R-1', name: 'Nivel uno' },
    competencyProfile: { code: 'PERF', name: 'Perfil' }, competencies: 'Competencias técnicas: Planificación; Presupuesto. Competencias transversales: Probidad. Observaciones régimen: nota del cargo.', educationRequirements: 'Título profesional' },
  classificationOverrideReason: 'Justificación registrada de la excepción',
  capacity: { authorizedSlots: 2, authorizedHours: 88, referenceHours: 44, authorizedFte: 2, occupiedSlots: 1, occupiedHours: 22, occupiedFte: 0.5, availableSlots: 1, availableHours: 66, status: 'PARCIAL', overAllocated: false },
  budgetAmount: '72000000',
  professionalRequirements: [
    { mandatory: true, notes: 'Observación registrada', catalogItem: { catalogType: 'PROFESSION', code: 'PR-1', name: 'Abogado/a' } },
    { mandatory: false, notes: null, catalogItem: { catalogType: 'PROFESSIONAL_SPECIALTY', code: 'ES-1', name: 'Gestión', parent: { name: 'Abogado/a' } } },
  ],
  requirements: { especialidad: 'Gestión', formacion: 'Título profesional', competencias: ['Planificación', 'Liderazgo'] },
} as unknown as PositionDetail;
const at = { issuedAt: new Date(2026, 11, 1, 10, 0) };

describe('PDF-POS ficha de posición: contenido', () => {
  it('formato chileno: FTE con tres decimales y montos con separador de miles', () => {
    expect(fixed(1)).toBe('1,000'); expect(fixed(0.5)).toBe('0,500'); expect(fixed(null)).toBe('');
    const t = text(buildPositionPdf(full, at));
    expect(t).toContain('2,000'); expect(t).toContain('0,500'); expect(t).toContain('$ 72.000.000');
  });
  it('estructura: ubicación física con dirección, independiente de establecimiento y lugar', () => {
    const t = text(buildPositionPdf(full, at));
    expect(t).toContain('Ubicaci'); expect(t).toContain('UBI-1'); expect(t).toContain('Pasaje El Ruil 2631'); expect(t).toContain('EST-1'); expect(t).toContain('LUG-1');
  });
  it('cargo: excepción con justificación y atributos heredados identificados', () => {
    const t = text(buildPositionPdf(full, at));
    expect(t).toContain('Justificaci'); expect(t).toContain('Justificación registrada de la excepción'.slice(0, 20));
    expect(t).toContain('excepci'); expect(t).toContain('heredado');
    const noReason = text(buildPositionPdf({ ...full, classificationOverrideReason: null } as PositionDetail, at));
    expect(noReason).toMatch(/\(No registrada\) Tj/);
    const inherited = text(buildPositionPdf({ ...full, occupationalFamily: { code: 'F-CAR', name: 'Familia cargo' }, classificationOverrideReason: null } as PositionDetail, at));
    expect(inherited).not.toMatch(/\(No registrada\) Tj/);
  });
  it('requisitos: obligatorios y deseables, observaciones, sin repetir información idéntica', () => {
    const t = text(buildPositionPdf(full, at));
    expect(t).toContain('Obligatorios'); expect(t).toContain('Deseables'); expect(t).toContain('Observación registrada'); expect(t).toContain('profesi');
    // «Especialidad: Gestión» ya figura como requisito de catálogo y la formación del cargo es idéntica a la del puesto.
    expect(t.match(/Formaci.n \(seg.n el cargo\)/g)).toBeNull();
    expect((t.match(/\(Gesti.n\)/g) ?? []).length).toBe(0);
  });
  it('competencias: listas individuales, heredadas del cargo vs. específicas, sin duplicar', () => {
    expect(cargoCompetencyGroups('Competencias técnicas: A; B. Competencias transversales: C.')).toEqual([{ title: 'Competencias técnicas', items: ['A', 'B'] }, { title: 'Competencias transversales', items: ['C'] }]);
    expect(cargoCompetencyGroups('A; B\nC')).toEqual([{ title: '', items: ['A', 'B', 'C'] }]);
    expect(cargoCompetencyGroups(null)).toEqual([]);
    const t = text(buildPositionPdf(full, at));
    expect(t).toContain('Heredadas del cargo'); expect(t).toContain('Espec'); expect(t).toContain('(Liderazgo)');
    expect((t.match(/\(Planificaci.n\)/g) ?? []).length).toBe(1);
    expect(t).toContain('nota del cargo');
  });
});

describe('PDF-POS ficha de posición: paginación', () => {
  const many = {
    ...full,
    professionalRequirements: Array.from({ length: 60 }, (_, i) => ({ mandatory: true, notes: `Observación ${i}`, catalogItem: { catalogType: 'PROFESSION', code: `PR-${i}`, name: `Profesión ${i}` } })),
    requirements: { competencias: Array.from({ length: 80 }, (_, i) => `Competencia ${i}`) },
  } as unknown as PositionDetail;
  const pages = (d: ReturnType<typeof buildPositionPdf>) => Array.from({ length: d.getNumberOfPages() }, (_, i) => ((d.internal as unknown as { pages: string[][] }).pages[i + 1] ?? []).join('\n'));
  it('repite encabezado de tabla y título como «continuación»; pie con página, código y versión en todas', () => {
    const ps = pages(buildPositionPdf(many, at));
    expect(ps.length).toBeGreaterThan(2);
    expect(ps.some((x) => x.includes('(continuaci'))).toBe(true);
    const cont = ps.filter((x) => x.includes('REQUISITOS PROFESIONALES \\(continuaci'));
    expect(cont.length).toBeGreaterThan(0);
    cont.forEach((x) => expect(x).toContain('(Requisito)'));
    ps.forEach((x, i) => { expect(x).toContain(`gina ${i + 1} de ${ps.length}`); expect(x).toContain('versi'); expect(x).toContain('DEMO-POS-SG-001'); });
  });
  it('ningún título de sección queda como último elemento de una página', () => {
    const titles = ['IDENTIFICACI', 'ESTRUCTURA ORGANIZACIONAL', 'CARGO Y CLASIFICACI', 'DOTACI', 'CENTROS DE COSTO', 'REQUISITOS PROFESIONALES', 'COMPETENCIAS', 'REG', 'VERSI'];
    for (const d of [buildPositionPdf(full, at), buildPositionPdf(many, at)]) {
      for (const pg of pages(d)) {
        const texts = [...pg.matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]).filter((s) => !/^GPR|^P.gina|Ficha de Posici|versi.n \d|^EMPRESA|^Empresa Uno/.test(s));
        const last = texts[texts.length - 1] ?? '';
        expect(titles.some((t) => last.startsWith(t))).toBe(false);
      }
    }
  });
});

describe('PDF-POS logotipo en la ficha', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sizes = (d: ReturnType<typeof buildPositionPdf>) => Array.from({ length: d.getNumberOfPages() }, (_, i) => {
    const m = /([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ cm\s*\/I\d+ Do/.exec(((d.internal as unknown as { pages: string[][] }).pages[i + 1] ?? []).join('\n'));
    return m ? [Number(m[1]), Number(m[2])] : null;
  });
  it('todas las páginas al doble del tamaño base (cuadrado: 88 × 88 pt)', () => {
    const many = { ...base, requirements: { competencias: Array.from({ length: 120 }, (_, i) => `Competencia ${i}`) } } as unknown as PositionDetail;
    const s = sizes(buildPositionPdf(many, { logo: { data: png, width: 1000, height: 1000 }, issuedAt: new Date(2026, 11, 1) }));
    expect(s.length).toBeGreaterThan(1);
    expect(s[0]![0]).toBeCloseTo(88, 0); expect(s[0]![1]).toBeCloseTo(88, 0);
    s.forEach((x) => { expect(x![0]).toBeCloseTo(88, 0); expect(x![1]).toBeCloseTo(88, 0); });
  });
  it('logotipo ancho: proporción conservada dentro de 260 × 88 pt', () => {
    const s = sizes(buildPositionPdf(base, { logo: { data: png, width: 900, height: 100 }, issuedAt: new Date(2026, 11, 1) }));
    expect(s[0]![0] / s[0]![1]).toBeCloseTo(9, 1); expect(s[0]![0]).toBeLessThanOrEqual(260.01);
  });
});

describe('PDF-POS peso y regímenes', () => {
  // Imagen opaca de 800 × 800 (como la que prepara el navegador): el PDF debe quedar liviano y con una sola copia.
  const jpeg800 = (() => {
    const c = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64');
    return 'data:image/jpeg;base64,' + c.toString('base64');
  })();
  it('el logotipo se incrusta una sola vez y comprimido en todas las páginas', () => {
    const many = { ...base, requirements: { competencias: Array.from({ length: 120 }, (_, i) => `Competencia ${i}`) } } as unknown as PositionDetail;
    const d = buildPositionPdf(many, { logo: { data: jpeg800, width: 1, height: 1, format: 'JPEG' }, issuedAt: new Date(2026, 11, 1) });
    const out = d.output();
    expect(d.getNumberOfPages()).toBeGreaterThan(1);
    expect((out.match(/\/Subtype \/Image/g) ?? []).length).toBe(1);
    expect(out).toContain('/DCTDecode');
  });
  it('regímenes permitidos: solo la denominación, sin el código técnico', () => {
    const t = text(buildPositionPdf({ ...base, laborRegimes: [{ laborRegime: { code: 'CODIGO_TRABAJO', name: 'Código del Trabajo' } }] } as unknown as PositionDetail, at));
    expect(t).toContain('(Código del Trabajo)'.replace('ó', 'ó'));
    expect(t).not.toContain('CODIGO_TRABAJO');
  });
});

describe('PDF-POS ficha de posición: presentación (revisión v15)', () => {
  it('profesiones y especialidades sin código interno; requisitos de habilitación conservan su código', () => {
    const t = text(buildPositionPdf({ ...full, professionalRequirements: [...(full.professionalRequirements ?? []),
      { mandatory: true, notes: null, catalogItem: { catalogType: 'PROFESSIONAL_REQUIREMENT', code: 'REQ-DIR', name: 'Experiencia directiva' } }] } as PositionDetail, at));
    expect(t).toContain('Abogado/a'); expect(t).not.toContain('PR-1'); expect(t).not.toContain('ES-1'); expect(t).toContain('REQ-DIR');
  });
  it('la observación de régimen del cargo va en «Regímenes laborales», no en Competencias', () => {
    const t = text(buildPositionPdf(full, at));
    expect(t.indexOf('MENES LABORALES')).toBeGreaterThan(0);
    expect(t.indexOf('nota del cargo')).toBeGreaterThan(t.indexOf('MENES LABORALES'));
  });
  it('presupuesto: período registrado o «no informado» (no se infiere)', () => {
    expect(text(buildPositionPdf(full, at))).toMatch(/odo no(\) Tj\s+T\* \(| )informado/);
    expect(text(buildPositionPdf({ ...full, budgetPeriodicity: 'ANUAL' } as PositionDetail, at))).toContain('$ 72.000.000 anual');
  });
  it('DOC-01: aprobación, responsables, firma simulada, QR y verificación en la ficha', () => {
    const doc = {
      position: { id: 'p1', code: 'DEMO-POS-SG-001', title: 'Secretario/a General' },
      version: { id: 'v', number: 17, changeType: 'MODIFICACION', effectiveDate: '2026-12-01T00:00:00.000Z', performedAt: '2026-12-01T23:07:55.869Z', performedBy: 'admin@gpr.local', registrant: { kind: 'CUENTA_TECNICA', account: 'admin@gpr.local', fullName: null, functionalRole: 'x' } },
      approval: { status: 'APROBADA', label: 'Aprobada', approved: true, submitted: null, reviewed: null, rejected: null,
        approvedBy: { by: 'apr@gpr.local', at: '2026-07-01T23:07:00.000Z', identity: { kind: 'PERSONA', account: 'apr@gpr.local', fullName: 'Ana Pérez Soto', functionalRole: 'Jefa de Personas (Jefe/a de área)' } } },
      versionStatus: 'VIGENTE', versionStatusLabel: 'Versión oficial vigente (aprobada).', latestVersion: 17, officialVersion: 17, renderable: true,
      signature: { status: 'FIRMA_SIMULADA', label: 'Firma simulada para efectos de prueba, sin validez jurídica como firma electrónica — solicitud FES-1', simulated: true, legend: 'Firma simulada para efectos de prueba, sin validez jurídica como firma electrónica', signers: [{ role: 'REPRESENTANTE_LEGAL', fullName: 'Firmante de prueba', status: 'FIRMADO', actedAt: '2026-12-02T01:00:00.000Z' }], completedAt: null },
      officialDocument: { id: 'g', number: 'GD-2026-000007', status: 'VIGENTE' },
      verification: { code: '71YV-1X8D-N7CN-BE19', path: '/verificar-documento/71YV-1X8D-N7CN-BE19', contentSha256: 'x' },
      company: { code: 'DEMO-GPR', legalName: 'EMPRESA DEMOSTRACIÓN GPR', rut: null, address: null, city: null, timeZone: 'America/Santiago' },
    } as unknown as import('./positionPdf').FichaDocument;
    const t = text(buildPositionPdf(full, { issuedAt: new Date('2026-12-01T23:30:00Z'), doc, verifyBaseUrl: 'https://gpr.example' }));
    expect(t).toContain('71YV-1X8D-N7CN-BE19'); expect(t).toContain('verificar-documento/71YV-1X8D-N7CN-BE19');
    expect(t).toMatch(/01-12-2026 20:07 \\?\(UTC-3\\?\)/); // registro en hora de Chile (verano)
    expect(t).toContain('01-07-2026 19:07'); expect(t).toMatch(/UTC-4/); // aprobación en invierno: otro desfase, sin ajustes fijos (la línea puede ajustarse)
    expect(t).toContain('Ana P'); expect(t).toContain('Jefa de Personas');
    expect(t).toContain('Cuenta t'); expect(t).toContain('sin persona vinculada');
    expect(t).toContain('sin validez jur'); expect(t).toContain('GD-2026-000007');
    expect(t).toContain('No registrado en el'); // RUT faltante: no se inventa
    expect(t).not.toContain('BORRADOR - NO APROBADO');
    expect((t.match(/ re\n/g) ?? []).length).toBeGreaterThan(200); // módulos del QR dibujados
    const draft = text(buildPositionPdf(full, { ...at, doc: { ...doc, approval: { ...doc.approval, status: 'PENDIENTE_APROBACION', label: 'Pendiente de aprobación', approved: false, approvedBy: null }, versionStatus: 'EN_TRAMITE', versionStatusLabel: 'Versión actual de la posición, no aprobada' } }));
    expect(draft).toContain('BORRADOR - NO APROBADO'); expect(draft).toContain('DOCUMENTO NO APROBADO'); expect(draft).toContain('Sin aprobaci');
  });
  it('DOC-01: competencias coincidentes en singular y plural', () => {
    const one = text(buildPositionPdf({ ...full, requirements: { ...full.requirements, competencias: ['Planificación', 'Liderazgo'] } } as PositionDetail, at));
    expect(one).toContain('1 competencia de la posici'); expect(one).not.toContain('competencia(s)');
    const two = text(buildPositionPdf({ ...full, requirements: { ...full.requirements, competencias: ['Planificación', 'Presupuesto', 'Liderazgo'] } } as PositionDetail, at));
    expect(two).toContain('2 competencias de la posici');
  });
  it('ubicaciones iguales se muestran una sola vez con la dirección', () => {
    const same = { code: 'UBI-1', name: 'Casa matriz' };
    const t = text(buildPositionPdf({ ...full, establishment: same, workplace: same } as PositionDetail, at));
    expect((t.match(/UBI-1/g) ?? []).length).toBe(1); expect(t).toContain('Pasaje El Ruil 2631');
    const d = text(buildPositionPdf(full, at));
    expect(d).toContain('EST-1'); expect(d).toContain('LUG-1'); expect(d).toContain('UBI-1');
  });
});
