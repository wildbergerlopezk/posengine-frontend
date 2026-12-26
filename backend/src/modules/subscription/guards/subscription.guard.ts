import { CanActivate, ExecutionContext, Injectable, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionService } from '../subscription.service';
import { IS_PUBLIC_KEY } from '../../../common/decorators/public.decorator';
import { SKIP_SUBSCRIPTION_CHECK_KEY } from '../../../common/decorators/skip-subscription-check.decorator';
import { UserRole } from '../../../generated/prisma/enums';

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly subscriptionService: SubscriptionService,
  ) {}

  private isEnforcementEnabled(): boolean {
    if (process.env.POSENGINE_DESKTOP_INSTALLATION === '1') {
      return false;
    }
    return process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS === 'true';
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.isEnforcementEnabled()) {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const skipCheck = this.reflector.getAllAndOverride<boolean>(
      SKIP_SUBSCRIPTION_CHECK_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (skipCheck) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      return true;
    }

    if (user.role === UserRole.SUPERADMIN) {
      return true;
    }

    if (!user.tenantId) {
      throw new ForbiddenException('No se ha detectado el inquilino correspondiente para el usuario');
    }

    let subscription: { status: string; expiresAt?: Date | null };
    try {
      subscription = await this.subscriptionService.getByTenant(user.tenantId);
    } catch {
      throw new ForbiddenException('Su suscripción no está activa o no fue encontrada.');
    }

    if (subscription.status !== 'ACTIVE') {
      throw new ForbiddenException('Su suscripción no está activa. Por favor, regularice su pago.');
    }

    if (subscription.expiresAt && new Date(subscription.expiresAt) <= new Date()) {
      throw new ForbiddenException('Su suscripción ha vencido. Por favor, renueve su plan.');
    }

    return true;
  }
}
