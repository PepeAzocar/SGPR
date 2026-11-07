import { Global, Module } from '@nestjs/common';
import { IdentityService } from './identity.service.js';
import { EmployerScopeService } from '../security/employer-scope.js';

@Global()
@Module({ providers: [IdentityService, EmployerScopeService], exports: [IdentityService, EmployerScopeService] })
export class IdentityModule {}
