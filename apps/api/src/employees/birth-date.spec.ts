import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';

const base = { documentType: 'CI', documentNumber: '11111111-1', firstName: 'Ana', lastName: 'Pérez' };
const create = (birthDate: unknown) => plainToInstance(CreateEmployeeDto, { ...base, birthDate });

describe('Ficha Persona — fecha de nacimiento (fecha sin hora)', () => {
  it('conserva exactamente el día informado (00:00 UTC, sin desplazamiento por zona horaria)', () => {
    for (const day of ['1990-05-15', '2000-01-01', '1985-12-31', '1960-03-01']) {
      const dto = create(day);
      expect(validateSync(dto)).toEqual([]);
      expect(dto.birthDate!.toISOString()).toBe(`${day}T00:00:00.000Z`);
    }
  });

  it('acepta el 29 de febrero de años bisiestos (incluido 2000) y rechaza el de años no bisiestos (incluido 1900)', () => {
    for (const day of ['2000-02-29', '1996-02-29', '2024-02-29']) {
      const dto = create(day);
      expect(validateSync(dto)).toEqual([]);
      expect(dto.birthDate!.toISOString().slice(0, 10)).toBe(day);
    }
    for (const day of ['2023-02-29', '1999-02-29', '1900-02-29']) expect(validateSync(create(day)).map((e) => e.property)).toEqual(['birthDate']);
  });

  it('un valor ISO con hora conserva su día (no resta un día por la zona horaria del navegador)', () => {
    expect(create('1990-05-15T00:00:00.000Z').birthDate!.toISOString().slice(0, 10)).toBe('1990-05-15');
    expect(create('1990-05-15T23:30:00-04:00').birthDate!.toISOString().slice(0, 10)).toBe('1990-05-15');
  });

  it('rechaza fechas inválidas, futuras o anteriores a 1900', () => {
    for (const v of ['15/05/1990', 'abc', '1990-13-01', '1899-12-31', '2999-01-01']) expect(validateSync(create(v)).map((e) => e.property)).toEqual(['birthDate']);
  });

  it('actualizaciones que no informan la fecha no la tocan; null la borra solo si se envía explícitamente', () => {
    const other = plainToInstance(UpdateEmployeeDto, { email: 'ana@x.cl' });
    expect(validateSync(other)).toEqual([]);
    expect({ ...other }.birthDate).toBeUndefined();
    const empty = plainToInstance(UpdateEmployeeDto, { birthDate: '' });
    expect(validateSync(empty)).toEqual([]);
    expect(empty.birthDate).toBeUndefined();
    const cleared = plainToInstance(UpdateEmployeeDto, { birthDate: null });
    expect(validateSync(cleared)).toEqual([]);
    expect(cleared.birthDate).toBeNull();
  });
});
