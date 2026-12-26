import {
  Controller, Get, Post, Patch, Param,
  Body, Query, Headers, HttpCode, HttpStatus,
} from '@nestjs/common';
import {
  ApiTags, ApiOperation, ApiResponse,
  ApiBearerAuth, ApiBody, ApiParam,
  ApiHeader,
} from '@nestjs/swagger';
import { PurchaseReturnService } from '../services/purchase-return.service';
import {
  ApplyPurchaseReturnCreditDto,
  ConfirmPurchaseReturnDto,
  CreatePurchaseReturnDto,
  SettlePurchaseReturnRefundDto,
} from '../dto/create-purchase-return.dto';
import { PurchaseReturnFilterDto } from '../dto/purchase-return-filter.dto';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { UserRole } from '../../../generated/prisma/enums';

@ApiTags('Purchase Returns')
@ApiBearerAuth('access-token')
@Controller('purchase-returns')
export class PurchaseReturnController {
  constructor(private readonly purchaseReturnService: PurchaseReturnService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Crear una devolución de compra (en estado PENDING)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiBody({ type: CreatePurchaseReturnDto })
  @ApiResponse({ status: 201, description: 'Devolución creada, pendiente de confirmación' })
  @ApiResponse({ status: 400, description: 'Unidades ya vendidas o cantidad inválida' })
  @ApiResponse({ status: 404, description: 'Compra o ítem no encontrado' })
  create(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: CreatePurchaseReturnDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.purchaseReturnService.create(tenantId, dto, actorId, idempotencyKey);
  }

  @Patch(':id/confirm')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Confirmar devolución — descuenta stock y actualiza estado de compra' })
  @ApiParam({ name: 'id', description: 'ID de la devolución' })
  @ApiResponse({ status: 200, description: 'Devolución confirmada, stock actualizado' })
  @ApiResponse({ status: 400, description: 'Unidades ya vendidas al momento de confirmar' })
  confirm(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: ConfirmPurchaseReturnDto,
  ) {
    return this.purchaseReturnService.confirm(id, tenantId, dto, actorId);
  }

  @Patch('settlements/:settlementId/settle')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Registrar que un reembolso pendiente fue recibido' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  settleRefund(
    @Param('settlementId') settlementId: string,
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: SettlePurchaseReturnRefundDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.purchaseReturnService.settleRefund(settlementId, tenantId, dto, actorId, idempotencyKey);
  }

  @Post('settlements/:settlementId/apply-credit')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Aplicar crédito de proveedor a una compra a crédito del mismo proveedor' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  applySupplierCredit(
    @Param('settlementId') settlementId: string,
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: ApplyPurchaseReturnCreditDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.purchaseReturnService.applySupplierCredit(settlementId, tenantId, dto, actorId, idempotencyKey);
  }

  @Patch(':id/cancel')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Cancelar una devolución PENDING — sin efecto en stock' })
  @ApiParam({ name: 'id', description: 'ID de la devolución' })
  @ApiResponse({ status: 200, description: 'Devolución cancelada' })
  cancel(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.purchaseReturnService.cancel(id, tenantId);
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listar devoluciones del tenant' })
  findAll(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: PurchaseReturnFilterDto,
  ) {
    return this.purchaseReturnService.findAll(
      tenantId,
      query.purchaseId,
      query.supplierId,
      query.page ?? 1,
      query.limit ?? 100,
    );
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener detalle de una devolución' })
  @ApiParam({ name: 'id', description: 'ID de la devolución' })
  findOne(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.purchaseReturnService.findOne(id, tenantId);
  }
}
