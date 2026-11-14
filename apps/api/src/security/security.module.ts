import { Module } from '@nestjs/common';
import { SecurityController } from './security.controller.js';
import { SecurityService } from './security.service.js';
import { RoleIncompatibilityService } from './role-incompatibility.service.js';
import { IdentityVerificationService } from './identity-verification.service.js';
@Module({ controllers:[SecurityController], providers:[SecurityService, RoleIncompatibilityService, IdentityVerificationService], exports:[RoleIncompatibilityService, SecurityService] })
export class SecurityModule {}
