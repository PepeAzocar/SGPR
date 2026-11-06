# Portal del Colaborador — Conformidad legal de feriados y descansos (06-11-2026)

Estado de cada regla: **Conforme** (verificada con su fuente), **Conforme con criterio** (la fuente deja un
punto interpretativo, que se indica) o **Requiere validación** (GPR no decide por sí solo).
Las normas están versionadas en `nl_norma`, con artículo, fuente, URL y vigencia. Un valor no se reescribe:
se registra una versión nueva.

| # | Regla | Implementación en GPR | Fuente | Estado |
|---|---|---|---|---|
| 1 | Feriado anual de 15 días hábiles con más de un año de servicio | `VAC_DIAS_BASE` = 15, por anualidad cumplida | CT art. 67 inc. 1 | Conforme |
| 2 | 20 días hábiles en las regiones XI y XII y en la provincia de Palena | `VAC_DIAS_ZONA_EXTREMA` = 20 (configuración por empresa) | CT art. 67 inc. 2 | Conforme |
| 3 | Feriado progresivo: +1 día por cada 3 nuevos años después de 10; máximo 10 años con empleadores anteriores | Fórmula `floor((años + min(prev,10) − 10) / 3)`; los años anteriores requieren antecedente y doble control | CT art. 68 | Conforme |
| 4 | El sábado es siempre inhábil para el feriado | Cuenta de lunes a viernes, sin festivos | CT art. 69 | Conforme |
| 5 | Feriado continuo; el exceso sobre 10 días puede fraccionarse de común acuerdo | No se impide fraccionar: se marca «requiere acuerdo», y la aprobación constituye ese acuerdo | CT art. 70 inc. 1 | Conforme |
| 6 | Acumulación hasta 2 períodos | Nunca se eliminan días; el Agente Auditor alerta desde 2 períodos acumulados | CT art. 70 inc. 2 | Conforme |
| 7 | Remuneración íntegra durante el feriado (fija, variable o mixta) | Componente fijo: sueldo base. Componente variable: **no se determina automáticamente** | CT art. 71 | Requiere validación: clasificar los conceptos variables y usar el promedio de los últimos 3 meses trabajados |
| 8 | Feriado proporcional al término del contrato | Días anuales / 12 por mes y treintavos por día (`VAC_PROPORCIONAL_DIVISOR_MESES`) | CT art. 73 inc. 3; criterio DT | Requiere validación del tratamiento de fracciones |
| 9 | Conversión de días hábiles a corridos al término | Desde el día siguiente al término, agregando sábados, domingos y festivos | Criterio DT | Conforme |
| 10 | Art. 74: empresas que interrumpen su actividad | Configuración por empresa; bloquea la solicitud individual | CT art. 74 | Conforme (depende de que la empresa lo declare) |
| 11 | Feriado colectivo de al menos 15 días hábiles; los días faltantes se consideran anticipados | Propuesta con doble control; mínimo 15 días hábiles | CT art. 76 | Conforme |
| 12 | Licencia médica durante el feriado: el feriado se suspende | Los días hábiles superpuestos vuelven al saldo (`VAC_SUSPENSION_LICENCIA`) | Dictamen DT 6256/279 (1995) | Conforme. No aplica al Estatuto Docente (régimen no calculado) |
| 13 | Descanso compensatorio: 1,5 horas de feriado por hora extra, con pacto escrito | `DC_FACTOR_DESCANSO` v2; exige un pacto vigente en Gestión Documental | CT art. 32 inc. 4 (Ley 21.561); Ord. DT 199/5 | Conforme |
| 14 | Máximo de 5 días hábiles | `DC_MAX_DIAS_ANUALIDAD` v2; el exceso no se acredita y debe pagarse | Íd. | Conforme con criterio: la ley dice «al año» y GPR lo aplica por **anualidad contractual**. Confirmar si debe ser año calendario |
| 15 | Uso dentro de 6 meses | `DC_PLAZO_USO_MESES` v2; los créditos vencidos se informan «a pago» y no se extinguen | Íd. | Conforme |
| 16 | Solicitud con 48 horas de anticipación; uso en días completos | `DC_ANTICIPACION_DIAS` v2 = 2 días; solo jornadas completas | Ord. DT 199/5; Reglamento 969 arts. 42–43 | Conforme |
| 17 | Las partes no pueden pactar límites adicionales al derecho | El pacto solo registra vigencia y documento, sin restricciones | Ord. DT 387/11 (2025) | Conforme |
| 18 | Calendario de feriados nacionales 2026–2027 | Cargados por regla legal (Leyes 2.977, 19.668, 20.148, 20.299 y 21.357), en estado **PENDIENTE** | — | Requiere validación por RR.HH., incluidos los feriados extraordinarios |
| 19 | Feriados regionales | La tabla los admite (`scope = REGIONAL`), pero el cálculo usa solo los nacionales | — | Requiere definir la región de prestación de servicios por contrato |
| 20 | Días hábiles y corridos en las solicitudes | Instantánea del calendario usado, guardada en cada solicitud | — | Conforme |

Fuentes consultadas: [DT Ord. 199/5](https://dt.gob.cl/legislacion/1624/w3-article-125738.html),
[Transtecnia, art. 32 inc. 4](https://transtecnia.cl/articulo-laboral/compensacion-de-horas-extraordinarias-por-dias-adicionales-de-feriado-art-32-inciso-4to-ct/),
[Derechopedia, licencia durante el feriado](https://www.derechopedia.cl/%C2%BFDebe_interrumpirse_el_per%C3%ADodo_de_vacaciones_si_el_trabajador_presenta_una_licencia_m%C3%A9dica_durante_ese_tiempo%3F),
[SUSESO](https://www.suseso.gob.cl/612/w3-article-38137.html).

GPR no cambió ninguna regla por su cuenta en los puntos 7, 8, 14, 18 y 19: requieren validación especializada.
