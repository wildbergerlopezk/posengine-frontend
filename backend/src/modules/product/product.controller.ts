import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { ProductService } from './product.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductFilterDto } from './dto/product-filter.dto';
import { ProductSearchDto } from './dto/product-search.dto';
import { ProductPriceHistoryQueryDto } from './dto/product-price-history-query.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../generated/prisma/enums';

@ApiTags('Product')
@ApiBearerAuth('access-token')
@Controller('product')
export class ProductController {
  constructor(private readonly productService: ProductService) { }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Crear un nuevo producto' })
  @ApiBody({ type: CreateProductDto })
  @ApiResponse({ status: 201, description: 'Producto creado correctamente' })
  @ApiResponse({ status: 409, description: 'Nombre, SKU o código de barras ya existe' })
  @ApiResponse({ status: 404, description: 'Categoría o subcategoría no encontrada' })
  create(
    @CurrentUser('tenantId') tenantId: string,
    @Body() dto: CreateProductDto,
  ) {
    return this.productService.create(tenantId, dto);
  }

  @Get()
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listar productos con filtros y paginación' })
  @ApiResponse({ status: 200, description: 'Lista de productos' })
  findAll(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ProductFilterDto,
  ) {
    return this.productService.findAll(tenantId, query);
  }

  @Get('search')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Buscar productos para selectores de venta y compra' })
  @ApiResponse({ status: 200, description: 'Productos encontrados y disponibilidad de más resultados' })
  searchForSelector(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ProductSearchDto,
  ) {
    return this.productService.searchForSelector(tenantId, query);
  }

  @Get('stock-summary')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener cantidades de productos por estado de stock' })
  getStockSummary(@CurrentUser('tenantId') tenantId: string) {
    return this.productService.getStockSummary(tenantId);
  }

  @Get('barcode/:barcode')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Buscar producto por código de barras (para escáner en caja)' })
  @ApiParam({ name: 'barcode', description: 'Código de barras del producto' })
  @ApiResponse({ status: 200, description: 'Producto encontrado' })
  @ApiResponse({ status: 404, description: 'Producto no encontrado' })
  findByBarcode(
    @Param('barcode') barcode: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productService.findByBarcode(barcode, tenantId);
  }

  @Get(':id')
  @Roles(UserRole.CASHIER, UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Obtener producto por ID' })
  @ApiParam({ name: 'id', description: 'ID del producto' })
  @ApiResponse({ status: 200, description: 'Producto encontrado' })
  @ApiResponse({ status: 404, description: 'Producto no encontrado' })
  findOne(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productService.findOne(id, tenantId);
  }

  @Get(':id/price-history')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Historial de precios de compra de un producto' })
  @ApiParam({ name: 'id', description: 'Product ID' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Página actual' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Cantidad de registros a obtener' })
  findPriceHistory(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ProductPriceHistoryQueryDto,
  ) {
    return this.productService.getPriceHistory(
      id,
      tenantId,
      query.page ?? 1,
      query.limit ?? 10,
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Actualizar producto por ID' })
  @ApiParam({ name: 'id', description: 'ID del producto' })
  @ApiBody({ type: UpdateProductDto })
  @ApiResponse({ status: 200, description: 'Producto actualizado correctamente' })
  @ApiResponse({ status: 404, description: 'Producto no encontrado' })
  @ApiResponse({ status: 409, description: 'Nombre, SKU o código de barras ya existe' })
  update(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
    @Body() dto: UpdateProductDto,
  ) {
    const { stockNotes, ...rest } = dto;
    return this.productService.update(id, tenantId, rest, stockNotes);
  }

  @Patch(':id/deactivate')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desactivar producto (soft delete)' })
  @ApiParam({ name: 'id', description: 'ID del producto' })
  @ApiResponse({ status: 200, description: 'Producto desactivado correctamente' })
  @ApiResponse({ status: 404, description: 'Producto no encontrado' })
  deactivate(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productService.deactivate(id, tenantId);
  }

  @Patch(':id/activate')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activar producto' })
  @ApiParam({ name: 'id', description: 'ID del producto' })
  @ApiResponse({ status: 200, description: 'Producto activado correctamente' })
  activate(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productService.activate(id, tenantId);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Eliminar producto permanentemente' })
  @ApiParam({ name: 'id', description: 'ID del producto' })
  @ApiResponse({ status: 200, description: 'Producto eliminado correctamente' })
  @ApiResponse({ status: 404, description: 'Producto no encontrado' })
  remove(
    @Param('id') id: string,
    @CurrentUser('tenantId') tenantId: string,
  ) {
    return this.productService.remove(id, tenantId);
  }
}
