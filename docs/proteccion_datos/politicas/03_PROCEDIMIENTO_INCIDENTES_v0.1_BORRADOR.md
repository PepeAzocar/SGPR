# Procedimiento de gestión de incidentes de seguridad

**Versión 0.1 · BORRADOR PARA REVISIÓN JURÍDICA · no publicado** · Tipo en GPR: `PROCEDIMIENTO_INCIDENTES`.
Base: art. 14 sexies de la Ley 21.719 (verificado en el texto oficial en DP-01). Plazos internos: decisión de la empleadora.

1. **Detección y registro.** Toda vulneración, sospechada o confirmada, se registra de inmediato en *Protección de Datos → Incidentes*. Se anotan la fecha de detección, la descripción, las categorías afectadas, el número de titulares y si incluye datos sensibles, de menores de 14 años o financieros.
2. **Contención.** Se suspenden los accesos comprometidos, se rotan las credenciales afectadas y se aíslan los equipos. Si el incidente compromete una clave de cifrado, se aplica la sección 5 de *Custodia de claves* (rotación).
3. **Evaluación del riesgo.** Se determina si existe un riesgo razonable para los derechos de los titulares. GPR calcula los deberes que resultan de los datos registrados (`incidentDuties()`).
4. **Reporte a la Agencia** por los medios más expeditos, cuando corresponda según el art. 14 sexies. Se anotan la fecha y la referencia.
5. **Aviso a los titulares** cuando afecte datos sensibles, de menores de 14 años o financieros. El aviso es claro y sencillo, e incluye la evidencia del envío.
6. **Medidas correctivas** con responsable y plazo (`dp_medida`). El Auditor alerta las vencidas (`DP_MEDIDA_VENCIDA`).
7. **Cierre.** GPR **no permite cerrar** un incidente sin el reporte, el aviso y las medidas que correspondan. El registro y sus eventos son inalterables.

Plazos internos propuestos (DE):
- Registro dentro de 24 horas desde la detección.
- Evaluación dentro de 48 horas.
- Alerta `DP_INCIDENTE_ABIERTO` a los 3 días.
