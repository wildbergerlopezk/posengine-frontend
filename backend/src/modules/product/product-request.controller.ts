import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Roles } from '../../common/decorators/roles.decorator'
import { UserRole } from '../../generated/prisma/enums'
import { CreateProductRequestDto } from './dto/create-product-request.dto'
import { UpdateProductRequestDto } from './dto/update-product-request.dto'
import { ProductRequestFilterDto } from './dto/product-request-filter.dto'
import { ProductRequestService } from './product-request.service'

@ApiTags('Product Requests')
@ApiBearerAuth('access-token')
@Controller('product-requests')
export class ProductRequestController {
  constructor(private readonly productRequestService: ProductRequestService) {}

  @Get()
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listar productos preguntados/faltantes priorizados por cantidad' })
  findAll(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ProductRequestFilterDto,
  ) {
    return this.productRequestService.findAll(tenantId, query)
  }

  @Post()
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Registrar un producto solicitado o sumar +1 si ya existe pendiente' })
  create(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProductRequestDto,
  ) {
    return this.productRequestService.create(tenantId, userId ?? null, dto)
  }

  @Post(':id/increment')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Sumar +1 a una solicitud de producto existente' })
  increment(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productRequestService.increment(id, tenantId)
  }

  @Patch(':id')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Actualizar nombre, nota o estado de una solicitud de producto' })
  update(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
    @Body() dto: UpdateProductRequestDto,
  ) {
    return this.productRequestService.update(id, tenantId, dto)
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Eliminar una solicitud de producto' })
  remove(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productRequestService.remove(id, tenantId)
  }
}
