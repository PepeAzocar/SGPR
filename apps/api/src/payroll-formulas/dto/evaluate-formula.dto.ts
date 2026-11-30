import { IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Probador ("Testear"): además de la expresión y los valores de prueba, recibe el contexto que
 * determina qué variables admite la fórmula (concepto, etapa, dependencias, comportamiento frente
 * al Splitter y reajustabilidad), el mismo que valida el guardado.
 */
export class EvaluateFormulaDto {
  @IsString()
  @MaxLength(2000)
  formulaExpression: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  condition?: string;

  @IsObject()
  variables: Record<string, number>;

  /** Concepto de la fórmula (obligatorio para validar las variables). */
  @IsOptional()
  @IsString()
  conceptId?: string;

  @IsOptional()
  @IsIn(['PRE', 'POST'])
  stage?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dependsOn?: string[];

  @IsOptional()
  @IsString()
  segmentation?: string | null;

  /** ACUM-01: empresa, régimen y grupo de la versión (alcance de los acumuladores locales). */
  @IsOptional() @IsString() legalEntityId?: string | null;
  @IsOptional() @IsString() laborRegimeId?: string | null;
  @IsOptional() @IsString() targetGroupId?: string | null;

  /** La versión tiene reajustabilidad (habilita MONTO_BASE). */
  @IsOptional()
  @IsBoolean()
  adjustment?: boolean;

  /** Versión en edición (se excluye al buscar etapas y ciclos). */
  @IsOptional()
  @IsString()
  formulaId?: string;
}
