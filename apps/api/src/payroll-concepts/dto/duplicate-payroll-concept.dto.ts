import { IsArray, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

/** CT-HAB-01 · «Duplicar concepto»: lo que el operador puede cambiar al copiar. La clasificación legal no se edita aquí. */
export class DuplicatePayrollConceptDto {
  @IsString() @MaxLength(40) code: string;
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom: string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveTo?: string;
  /** Versión de fórmula del concepto de origen (por defecto, la más reciente no rechazada). */
  @IsOptional() @IsInt() @Min(1) formulaVersion?: number;
  /** Nuevo valor del monto base (MONTO_BASE: pesos, %, UF, UTM o IMM según el modo del origen). */
  @IsOptional() @IsNumber() adjustmentAmount?: number;
  /** Condiciones de aplicación y cobertura de la copia (si se omiten, se copian las del origen). */
  @IsOptional() @IsArray() conditions?: Array<{ code: string; label: string; expression: string }>;
  @IsOptional() @IsObject() coverage?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
