import { Global, Module } from '@nestjs/common';
import { IntegrationOutboxService } from './integration-outbox.service.js';

/** Global: cada servicio de Gestión de Personas registra sus eventos de integración. */
@Global()
@Module({
  providers: [IntegrationOutboxService],
  exports: [IntegrationOutboxService],
})
export class IntegrationOutboxModule {}
