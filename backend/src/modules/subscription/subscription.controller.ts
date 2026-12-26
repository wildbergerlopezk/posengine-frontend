import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { SubscriptionService } from './subscription.service';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { SkipSubscriptionCheck } from '../../common/decorators/skip-subscription-check.decorator';

@ApiTags('Subscription')
@ApiBearerAuth('access-token')
@SkipSubscriptionCheck()
@Controller('subscription')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  // SAAS BILLING HOOK:
  // This endpoint can later return payment history, invoice status, and plan
  // upgrade/downgrade information for the tenant owner.
  @Get('me')
  @ApiOperation({ summary: 'Obtener la suscripción activa del tenant actual' })
  @ApiResponse({ status: 200, description: 'Devuelve los detalles de la suscripción y el plan' })
  @ApiResponse({ status: 401, description: 'No autorizado' })
  @ApiResponse({ status: 404, description: 'Suscripción no encontrada' })
  async getMySubscription(@CurrentUser() user: AuthenticatedUser) {
    if (!user.tenantId) {
      throw new Error('El usuario no pertenece a ningún inquilino');
    }
    return this.subscriptionService.getByTenant(user.tenantId);
  }
}
