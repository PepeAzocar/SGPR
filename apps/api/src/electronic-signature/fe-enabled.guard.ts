import { CanActivate, Injectable, ServiceUnavailableException } from '@nestjs/common';

/** GPR-FE puede desactivarse (GPR_FE_ENABLED=false) sin afectar a GPR-GD, que sigue operativo. */
export function signatureModuleEnabled() {
  return (process.env.GPR_FE_ENABLED ?? 'true').toLowerCase() !== 'false';
}

@Injectable()
export class FeEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!signatureModuleEnabled()) throw new ServiceUnavailableException('Firma Electrónica (GPR-FE) está desactivada; la Gestión Documental sigue operativa');
    return true;
  }
}
