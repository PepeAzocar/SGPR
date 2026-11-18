// Se ejecuta con el vitest del API:  node ../api/node_modules/vitest/vitest.mjs run --root . src
// ACC-FIX: distinción entre 404 de RUTA inexistente (API desfasada) y 404 de RECURSO inexistente.
import { describe, expect, it } from 'vitest';
import { ApiError, friendly, isRouteMissing, parseErrorBody } from './client';

const HTML_404 = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot GET /api/employees/abc/context</pre>\n</body>\n</html>\n';

describe('ACC-FIX cuerpo de error de la API', () => {
  it('ruta inexistente (HTML de Express) → routeMissing con mensaje legible, nunca «Error 404»', () => {
    const r = parseErrorBody(404, HTML_404);
    expect(r.routeMissing).toBe(true);
    expect(r.message).toMatch(/no existe en la API en ejecución \(GET \/api\/employees\/abc\/context\)/);
    expect(r.message).not.toBe('Error 404');
  });
  it('ruta inexistente informada en JSON («Cannot GET») también se reconoce', () => {
    expect(parseErrorBody(404, JSON.stringify({ statusCode: 404, message: 'Cannot POST /api/x/1/terminate', error: 'Not Found' })).routeMissing).toBe(true);
  });
  it('recurso inexistente (JSON de Nest) conserva su mensaje y NO es ruta inexistente', () => {
    const r = parseErrorBody(404, JSON.stringify({ statusCode: 404, message: 'Persona no encontrada', error: 'Not Found' }));
    expect(r).toEqual({ message: 'Persona no encontrada', details: [], routeMissing: false });
  });
  it('403 y 409 conservan el mensaje del servidor; «Cannot» solo cuenta con 404', () => {
    expect(parseErrorBody(403, JSON.stringify({ message: 'La persona no tiene relaciones con las empresas de su alcance' })).message).toBe('La persona no tiene relaciones con las empresas de su alcance');
    expect(parseErrorBody(409, JSON.stringify({ message: ['a', 'b'], motivos: ['a', 'x'] }))).toEqual({ message: 'a, b', details: ['a', 'x'], routeMissing: false });
    expect(parseErrorBody(400, JSON.stringify({ message: 'Cannot GET algo' })).routeMissing).toBe(false);
  });
  it('sin cuerpo o cuerpo no reconocible → «Error N» y sin marca de ruta', () => {
    expect(parseErrorBody(404, '')).toEqual({ message: 'Error 404', details: [], routeMissing: false });
    expect(parseErrorBody(502, 'Bad gateway')).toEqual({ message: 'Error 502', details: [], routeMissing: false });
  });
  it('isRouteMissing solo para ApiError 404 marcado', () => {
    expect(isRouteMissing(new ApiError(404, 'x', [], true))).toBe(true);
    expect(isRouteMissing(new ApiError(404, 'Persona no encontrada'))).toBe(false);
    expect(isRouteMissing(new Error('Cannot GET /api/x'))).toBe(false);
  });
  it('403 genérico de los guardias → mensaje de permiso en español; los mensajes propios se conservan', () => {
    expect(friendly(403, 'Forbidden resource')).toMatch(/no tiene permiso/);
    expect(friendly(403, 'El colaborador no pertenece a las empresas de su alcance')).toBe('El colaborador no pertenece a las empresas de su alcance');
  });
});
