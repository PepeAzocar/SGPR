# GPR · Gobernanza de los 15 tratamientos (DP-02)

Documento de trabajo preparado el 2026-11-09 **para revisión jurídica**. Nada de lo que sigue está activado:
- En GPR, los 15 tratamientos siguen en estado `POR_VALIDAR`.
- Ningún plazo de conservación está cargado ni se aplica en forma automática.
- No se publicó ninguna política.

## Cómo leer este documento

- **OV**: obligación verificada en el texto oficial de la Ley 21.719 (PDF del Diario Oficial, SHA-256 `a760962c…109e2a`, revisado en DP-01).
- **AV**: norma citada que **debe verificarse en su texto oficial** (BCN / LeyChile) antes de usarla. En esta preparación no se descargaron ni verificaron los textos del Código del Trabajo, el Código Tributario, el DL 3.500, la Ley 17.322, la Ley 14.908, el DFL 150 ni la Ley 19.799. Los artículos se citan como orientación y pueden contener imprecisiones.
- **IJ**: interpretación jurídica que debe decidir un abogado competente.
- **DE**: decisión de la empleadora (política interna), sin plazo legal identificado.

Regla común, art. 3° c) de la Ley 21.719 (OV): los datos se conservan solo el tiempo necesario para la finalidad, salvo una obligación legal. Al vencer el plazo, la opción por defecto propuesta es **bloquear y anonimizar**, no borrar, mientras no se resuelva la matriz de obligaciones de conservación.

## 1. Matriz de los tratamientos

| Cód. | Tratamiento | Finalidad | Fundamento de licitud propuesto (Ley 21.719) | Categorías y sensibilidad | Destinatarios | Plazo de conservación propuesto | Fundamento del plazo | Estado |
|---|---|---|---|---|---|---|---|---|
| T01 | Relación laboral y ficha | Celebrar, ejecutar y administrar el contrato | Art. 13 c), ejecución del contrato (OV en cuanto a la existencia de la base) | Identificación, contacto, contrato, cargo, jornada · NORMAL | Empleador; Dirección del Trabajo cuando la ley lo exija | **Término de la relación + 5 años** | Prescripción laboral, CT art. 510 (AV); cobro de cotizaciones, Ley 17.322 (AV). Se adopta el plazo mayor | IJ |
| T02 | Remuneraciones y liquidaciones | Calcular, liquidar y pagar | Art. 13 b) obligación legal y c) contrato; art. 16 e) para datos socioeconómicos (IJ) | Remuneraciones, descuentos, líquido · SENSIBLE | Empleador; bancos; entidades previsionales | **El mayor entre 6 años desde el cierre del año tributario y 5 años desde el término** | CTrib. arts. 17 y 200 (AV); Ley 17.322 (AV). Existe un uso previsional de largo plazo (historial para pensiones) | IJ |
| T03 | Cotizaciones previsionales y de salud | Declarar y pagar cotizaciones | Art. 13 b); art. 16 e) y f) para la salud (IJ) | AFP, salud, cesantía, APV · SENSIBLE | AFP, Fonasa/Isapre, AFC, Previred | **Término + 5 años** | Ley 17.322, prescripción del cobro (AV); DL 3.500 (AV) | IJ |
| T04 | Impuesto y declaraciones juradas | Retener y declarar el impuesto | Art. 13 b) | Renta tributable, impuesto · NORMAL | SII | **6 años desde el cierre del año comercial** | CTrib. arts. 17 y 200 (AV) | IJ |
| T05 | Licencias médicas y subsidios | Tramitar licencias y su efecto en remuneraciones | Art. 16 e) y art. 16 bis, datos de salud (OV en cuanto a la regla especial; su aplicación es IJ) | Licencia, días, pagador, documentos médicos · ESPECIAL | Empleador; COMPIN, Isapre o CCAF | **Datos del efecto en remuneraciones: igual que T02. Documentos clínicos: 2 años desde la resolución y el pago del subsidio** | Minimización (art. 3° c, OV); CT art. 510 (AV). No se identificó un plazo legal propio para la copia del documento médico | IJ + DE |
| T06 | Grupo familiar y asignación | Reconocer cargas y pagar la asignación | Art. 13 b); art. 16 e) (IJ). Incluye menores de edad: art. 16 quáter, regla especial para niños, niñas y adolescentes (OV; su alcance para las cargas es IJ) | Cargas, incluidos menores · ESPECIAL | Empleador; IPS o CCAF | **Hasta extinguir la carga + 5 años** | DFL 150, restitución de asignaciones indebidas (AV) | IJ |
| T07 | Afiliación sindical y cuotas | Descontar y enterar cuotas | Art. 13 b); art. 16 e) (IJ) | Afiliación · ESPECIAL | Organización sindical | **Desafiliación + 2 años** (los descuentos se conservan con T02) | CT art. 510 (AV); minimización | IJ |
| T08 | Retenciones judiciales | Cumplir órdenes judiciales | Art. 13 b), obligación legal | Obligación, resolución, alimentarios, cuenta · ESPECIAL | Tribunal; destinatario autorizado | **Hasta el alzamiento de la orden + 5 años** | Ley 14.908, responsabilidad del empleador (AV) | IJ |
| T09 | Datos bancarios | Pagar remuneraciones y finiquitos | Art. 13 c) | Banco, tipo y número de cuenta · SENSIBLE (financiero; art. 14 sexies, aviso a titulares) | Banco pagador | **Cuenta maestra: último pago + 2 años. Copia en instrucciones de pago: igual que T02** | CT art. 510 (AV); minimización | IJ + DE |
| T10 | Desvinculaciones y finiquitos | Terminar la relación y pagar | Art. 13 b) y c) | Causal, cálculo, ratificación · SENSIBLE | Dirección del Trabajo; ministro de fe; tribunal | **Término + 5 años** | CT arts. 168 y 510 (AV); Ley 17.322 (AV) | IJ |
| T11 | Feriados y ausencias | Administrar feriado y permisos | Art. 13 b) y c) | Solicitudes, saldos · NORMAL | Empleador | **Término + 2 años** | CT arts. 67 a 73 y 510 (AV) | IJ |
| T12 | Expediente digital y firma | Custodiar y firmar documentos laborales | Art. 13 b) y c) | Documentos y evidencias de firma · SENSIBLE | Empleador; proveedor de firma (encargado, art. 15 bis) | **El plazo del tratamiento al que pertenece cada documento. Evidencia de firma: lo mismo que el documento** | Ley 19.799 (AV); la integridad de la prueba exige conservar la evidencia junto con el documento | IJ |
| T13 | Prestadores a honorarios | Contratar y pagar servicios | Art. 13 c) y b) | Identificación, boletas, pagos · NORMAL | SII; banco | **6 años desde el cierre del año comercial** | CTrib. arts. 17 y 200 (AV) | IJ |
| T14 | Cuenta y servicios del Portal | Acceso seguro del colaborador | Art. 13 c) | Credenciales, MFA, sesiones, solicitudes · NORMAL | Empleador | **Cuenta: término + 6 meses. Sesiones expiradas: 90 días. Solicitudes de derechos: 5 años** | DE (sin plazo legal identificado); art. 3° e), demostrar cumplimiento (OV) | DE + IJ |
| T15 | Seguridad y auditoría de accesos | Proteger y demostrar cumplimiento | Art. 13 b); art. 14 quinquies (OV) | Registros de acceso, auditoría, incidentes · NORMAL | Responsable; Agencia cuando la ley lo exija | **Registros de acceso: 2 años. Incidentes y su registro: 5 años** | Art. 14 sexies exige llevar un registro de incidentes (OV), sin fijar su duración; los plazos son DE | DE + IJ |

Observaciones transversales:
1. **El consentimiento no se usa como base en la relación laboral.** El desequilibrio entre las partes pone en duda que sea libre (IJ). Todas las bases propuestas son art. 13 b) o c).
2. **Datos sensibles (art. 16).** Las letras e) y f) se proponen para salud, seguridad social y afiliación sindical. Su aplicación exacta a cada caso es IJ.
3. **Decisiones automatizadas (art. 8° bis, OV).** El bloqueo automático de una liquidación queda registrado con su explicación y admite revisión humana (DP-01). Qué excepción del art. 8° bis aplica es IJ.
4. **Transferencias internacionales.** No se identificaron en GPR. Si un proveedor de firma o de nube aloja datos fuera de Chile, se debe completar la columna `transfers` (Título V, art. 27 y siguientes, OV; su aplicación es IJ).

## 2. Régimen por tipo de empleadora

GPR registra la naturaleza de la empleadora en `LegalEntity.employerNature`. Hoy existe 1 empresa, sin naturaleza informada y sin ficha en `dp_empresa`.

| `employerNature` | Régimen propuesto | Consecuencias que debe confirmar un abogado (IJ) |
|---|---|---|
| PRIVADO, PARTICULAR_SUBVENCIONADO, OTRO | Privado (Título II, régimen general) | Agencia de Protección de Datos como fiscalizador; infracciones y sanciones del Título VII (OV en cuanto a su existencia) |
| SERVICIO_PUBLICO, MUNICIPALIDAD, SLEP | Público (Título IV, arts. 20 y siguientes, OV en cuanto a su existencia) | El tratamiento se rige por sus competencias legales; responsabilidad del jefe de servicio; relación con la Ley 20.285 |
| CORPORACION_MUNICIPAL | **A definir**: es una persona jurídica de derecho privado que cumple funciones públicas | IJ prioritaria antes de configurar la ficha |

Acción pendiente: completar `employerNature` y la ficha de empresa en *Protección de Datos → Inventario* (responsable, encargado de prevención si existe, canal de contacto y régimen).

## 3. Pasos para validar (sin automatismos)

1. Un abogado revisa cada fila, verifica las normas AV en su texto oficial y decide las IJ.
2. Un usuario con `privacy.manage` crea en GPR una **nueva versión** del tratamiento con la base, el fundamento y los años de conservación validados. Las versiones anteriores no se modifican.
3. Otro usuario, distinto del autor, la valida (`privacy.validate`) y adjunta la evidencia: el informe jurídico. Solo entonces queda `VIGENTE`.
4. La alerta `DP_CONSERVACION_VENCIDA` se activa sola para los tratamientos con plazo. **No hay supresión automática.** Cada vencimiento se resuelve con un procedimiento aprobado: bloqueo, anonimización o eliminación con acta.
