import { SetMetadata } from '@nestjs/common';
import type { Role } from '../application/principal';

export const PUBLIC_KEY = 'auth:public';
export const ROLES_KEY = 'auth:roles';

/** Rota aberta, sem token (spec/05: health e metrics). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_KEY, true);

/** Papéis aceitos (basta um). Rota sem `@Roles` nem `@Public` é recusada com 403 (fail-closed). */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator => SetMetadata(ROLES_KEY, roles);
