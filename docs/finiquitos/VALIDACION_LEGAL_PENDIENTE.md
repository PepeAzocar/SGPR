# Desvinculaciones y Finiquitos: validación jurídica pendiente

Las 27 reglas de la matriz nacieron en estado **POR_VALIDAR** y los 8 regímenes, **inactivos**. Mientras no se validen, ningún expediente puede aprobarse ni calcularse en forma definitiva; solo se permiten simulaciones.

Las referencias normativas citan la norma y el artículo publicados en BCN LeyChile. Su texto vigente no fue contrastado artículo por artículo en esta implementación.

## Antes de activar cada régimen

| Régimen | Estado del motor | Qué falta |
|---|---|---|
| Código del Trabajo | Causales, plazos y prestaciones cargados por validar | Validar las 23 reglas y activar el régimen |
| Estatuto Docente (Ley 19.070) | Solo la causal genérica del art. 72 | Causales, prestaciones, plazos y feriado específicos |
| Asistentes de la Educación (Leyes 21.109 y 19.464) | Causal genérica con artículo por confirmar | Aplicación según entidad empleadora y prestaciones |
| APS (Ley 19.378) | Solo la causal genérica del art. 48 | Causales, prestaciones, plazos y feriado específicos |
| Estatuto Administrativo, Municipal y otros | Sin reglas | Definir si corresponden a este módulo |

## Puntos que requieren criterio jurídico

| N.º | Materia | Comportamiento actual de GPR |
|---|---|---|
| 1 | Base del art. 172 | Sueldo del contrato más el promedio de los tres últimos meses de haberes imponibles de Nómina, excluidos sueldo base, gratificación, horas extraordinarias y licencias. |
| 2 | Tope de 90 UF | Usa la UF aprobada del día de término; el artículo puede exigir otra fecha. |
| 3 | Contratos anteriores al 14-08-1981 | El tope de 330 días se aplica sin excepción. |
| 4 | Feriado | Compensa el saldo disponible y el devengado que entrega el motor de Feriados; los períodos acumulados por sobre lo permitido quedan advertidos. |
| 5 | Tratamiento tributario del feriado | Se informa por validar. |
| 6 | Imputación AFC | Solo con certificado oficial y decisión expresa; jurisprudencia por revisar. |
| 7 | Retenciones alimenticias (Ley 14.908 art. 13) | Monto y base se ingresan por componente; no hay porcentaje automático. Falta controlar el plazo de comunicación al tribunal. |
| 8 | Días hábiles | Excluyen domingos y feriados nacionales; los sábados cuentan como hábiles. |
| 9 | Indemnización por obra o faena, convencional y voluntaria | Se registra como partida con título; la convencional y la voluntaria exigen evaluación tributaria. |
| 10 | Declaración jurada de retenciones | Texto genérico; falta confirmar su forma exigida. |
| 11 | Plazo de pago tras aceptación electrónica DT | Se registra la fecha informada; no se calcula. |
| 12 | Pago en cuotas | Exige ratificación, suma exacta y cláusula de aceleración; las formalidades legales del convenio están por validar. |
| 13 | Término sobre el contrato | Usa el servicio de Contratos, que puede rechazarlo si hay nóminas iniciadas o cerradas en esas fechas. |
| 14 | Licencia médica y art. 161 | Bloquea automáticamente; otras restricciones por licencia no están modeladas. |
