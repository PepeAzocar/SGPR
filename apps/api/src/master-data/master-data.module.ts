import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { MasterDataController } from './master-data.controller.js';
import { MasterDataService } from './master-data.service.js';
import { RouteIndex } from './route-index.service.js';

/** MNT-01 — Mantenedores de datos maestros y parámetros del sistema (registro, permisos, importar/exportar). */
@Module({
  imports: [DiscoveryModule],
  controllers: [MasterDataController],
  providers: [MasterDataService, RouteIndex],
})
export class MasterDataModule {}
