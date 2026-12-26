import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common'
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiParam,
} from '@nestjs/swagger'
import { CashSessionService } from './cash-session.service'
import { OpenCashSessionDto } from './dto/open-cash-session.dto'
import { CloseCashSessionDto } from './dto/close-cash-session.dto'
import { CashSessionFilterDto } from './dto/cash-session-filter.dto'
import { CreateCashMovementDto } from './dto/create-cash-movement.dto'
import { ClassifyCashPaymentDto } from './dto/classify-cash-payment.dto'
import { CashSessionHistoryQueryDto } from './dto/cash-session-history-query.dto'
import { ReconciliationQueryDto } from './dto/reconciliation-query.dto'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Roles } from '../../common/decorators/roles.decorator'
import { UserRole } from '../../generated/prisma/enums'

@ApiTags('Cash Sessions')
@ApiBearerAuth('access-token')
@Controller('cash-sessions')
export class CashSessionController {
  constructor(private readonly cashSessionService: CashSessionService) {}

  @Post('active/movements')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registrar un movimiento manual de caja' })
  @ApiBody({ type: CreateCashMovementDto })
  @ApiResponse({ status: 201, description: 'Movimiento registrado correctamente' })
  @ApiResponse({ status: 400, description: 'No hay una sesión de caja activa' })
  addMovement(
    @CurrentUser('tenantId') tenantId: string,
    @Body() dto: CreateCashMovementDto,
  ) {
    return this.cashSessionService.addMovement(tenantId, dto)
  }

  @Post('open')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Abrir una nueva sesión de caja' })
  @ApiBody({ type: OpenCashSessionDto })
  @ApiResponse({ status: 201, description: 'Sesión de caja abierta correctamente' })
  @ApiResponse({ status: 409, description: 'Ya existe una sesión abierta' })
  open(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: OpenCashSessionDto,
  ) {
    return this.cashSessionService.open(tenantId, userId, dto)
  }

  @Get('current')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener la sesión de caja actualmente abierta' })
  @ApiResponse({ status: 200, description: 'Sesión actual (o null si no hay)' })
  getCurrent(@CurrentUser('tenantId') tenantId: string) {
    return this.cashSessionService.getCurrent(tenantId)
  }

  @Get('current/reconciliation')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listar pagos pendientes de conciliación de la caja abierta' })
  getReconciliationItems(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ReconciliationQueryDto,
  ) {
    return this.cashSessionService.getReconciliationItems(
      tenantId,
      query.page ?? 1,
      query.limit ?? 100,
    )
  }

  @Patch('current/reconciliation/:type/:paymentId')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Clasificar el medio de un pago existente en la caja abierta' })
  classifyPayment(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') userId: string,
    @Param('type') type: string,
    @Param('paymentId') paymentId: string,
    @Body() dto: ClassifyCashPaymentDto,
  ) {
    return this.cashSessionService.classifyPayment(tenantId, userId, type, paymentId, dto)
  }

  @Post(':id/close')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar una sesión de caja' })
  @ApiParam({ name: 'id', description: 'Cash Session ID' })
  @ApiBody({ type: CloseCashSessionDto })
  @ApiResponse({ status: 200, description: 'Sesión cerrada correctamente' })
  @ApiResponse({ status: 404, description: 'Sesión no encontrada' })
  close(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
    @Body() dto: CloseCashSessionDto,
  ) {
    return this.cashSessionService.close(tenantId, id, dto)
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listar sesiones de caja con paginación y filtros' })
  @ApiResponse({ status: 200, description: 'Lista de sesiones de caja' })
  findAll(
    @CurrentUser('tenantId') tenantId: string,
    @Query() filters: CashSessionFilterDto,
  ) {
    return this.cashSessionService.findAll(tenantId, filters)
  }

  @Get('history')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener historial mensual de sesiones de caja' })
  @ApiResponse({ status: 200, description: 'Historial mensual de sesiones' })
  getHistory(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: CashSessionHistoryQueryDto,
  ) {
    return this.cashSessionService.getHistory(
      tenantId,
      query.year,
      query.month,
    )
  }

  @Get(':id/report')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener reporte detallado de arqueo de caja' })
  @ApiParam({ name: 'id', description: 'Cash Session ID' })
  @ApiResponse({ status: 200, description: 'Reporte generado' })
  @ApiResponse({ status: 404, description: 'Sesión no encontrada' })
  getReport(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.cashSessionService.getReport(tenantId, id)
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener sesión de caja por ID' })
  @ApiParam({ name: 'id', description: 'Cash Session ID' })
  @ApiResponse({ status: 200, description: 'Sesión encontrada' })
  @ApiResponse({ status: 404, description: 'Sesión no encontrada' })
  findOne(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.cashSessionService.findOne(tenantId, id)
  }
}

