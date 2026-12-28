import { Controller, Get, Query, Res } from '@nestjs/common'
import type { Response } from 'express'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Roles } from '../../common/decorators/roles.decorator'
import { UserRole } from '../../generated/prisma/enums'
import { ReportRangeQueryDto } from './dto/report-range-query.dto'
import { ProductPerformanceQueryDto } from './dto/product-performance-query.dto'
import { StagnantStockQueryDto } from './dto/stagnant-stock-query.dto'
import { ReportsService } from './reports.service'

@ApiTags('Reports')
@ApiBearerAuth('access-token')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('sales-summary')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Resumen agregado SQL de ventas, rentabilidad real, categorías y medios de pago' })
  @ApiResponse({ status: 200, description: 'Resumen de ventas y rentabilidad' })
  getSalesSummary(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ReportRangeQueryDto,
  ) {
    return this.reportsService.getSalesSummary(tenantId, query)
  }

  @Get('profitability')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Ranking SQL de rentabilidad por producto usando costo real' })
  @ApiResponse({ status: 200, description: 'Rentabilidad por producto' })
  getProductProfitability(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ReportRangeQueryDto,
  ) {
    return this.reportsService.getProductProfitability(tenantId, query)
  }

  @Get('product-performance')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Ranking SQL de productos más vendidos y menos vendidos' })
  @ApiResponse({ status: 200, description: 'Top más vendidos y menos vendidos del período' })
  getProductPerformance(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ProductPerformanceQueryDto,
  ) {
    return this.reportsService.getProductPerformance(tenantId, query)
  }

  @Get('stagnant-stock')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Listado y resumen de productos con stock estancado sin ventas' })
  @ApiResponse({ status: 200, description: 'Productos estancados y capital inmovilizado' })
  getStagnantStock(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: StagnantStockQueryDto,
  ) {
    return this.reportsService.getStagnantStock(tenantId, query)
  }

  @Get('export.csv')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Exportar ventas del período en formato CSV' })
  @ApiResponse({ status: 200, description: 'Archivo CSV' })
  async exportSalesCsv(
    @CurrentUser('tenantId') tenantId: string,
    @Query() query: ReportRangeQueryDto,
    @Res() res: Response,
  ) {
    const { filename, csv } = await this.reportsService.exportSalesCsv(tenantId, query)
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    })
    res.send(csv)
  }
}
