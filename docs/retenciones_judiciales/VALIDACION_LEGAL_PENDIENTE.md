# Retenciones Judiciales: puntos pendientes de validación legal

Estos criterios no se resolvieron como supuestos silenciosos. Requieren confirmación de asesoría jurídica antes de operar con obligaciones reales. El texto de las normas citadas en el encargo no fue contrastado artículo por artículo en esta implementación.

| N.º | Materia | Comportamiento actual de GPR | Qué debe confirmarse |
|---|---|---|---|
| 1 | Límite de embargos (CT art. 57) | El embargo bloquea el definitivo hasta aprobar el parámetro `RJ_INEMBARGABLE_UF`, que no fue cargado. | Valor, vigencia y base exacta sobre la que opera la parte inembargable. |
| 2 | Límite de pensiones (Ley 14.908, art. 7) | Se aplica lo ordenado; no se recorta automáticamente. | Si el empleador debe advertir o solo cumplir la orden. |
| 3 | Base «líquido» | Haberes menos AFP, comisión, salud (incluida la adicional), AFC e impuesto. Los descuentos voluntarios no reducen la base. | Si la cotización adicional de salud y el APV deben tratarse distinto. |
| 4 | Asignación familiar | Excluida de la base de cálculo. | Si alguna resolución o norma exige incluirla. |
| 5 | UTM aplicable | UTM aprobada del período de nómina. | Si la resolución o la ley fija otro mes de valorización. |
| 6 | Mes parcial | El monto ordenado no se prorratea. | Tratamiento de ingresos o términos dentro del mes. |
| 7 | Prelación entre órdenes | Si exceden el disponible, se bloquea el definitivo y se deriva a revisión jurídica. | Regla de prelación aplicable. |
| 8 | Licencias médicas | Se descuenta solo sobre lo que paga el empleador y se deja nota. | Forma de comunicar la orden a la entidad pagadora del subsidio. |
| 9 | Honorarios | No se calcula descuento: el pago queda excluido del lote hasta la revisión jurídica. | Procedencia y base de la retención sobre honorarios. |
| 10 | Finiquitos | GPR no tiene módulo de finiquitos; solo alerta el término de contrato con obligación vigente. | Indemnizaciones afectas y comunicación al tribunal. |
| 11 | Registro Nacional de Deudores (art. 36) | Solo derivación manual a revisión jurídica. | Entidades y situaciones legalmente comprendidas. |
| 12 | Plazo de pago al destinatario | No se controla un plazo legal. | Plazo y forma de cumplimiento. |
