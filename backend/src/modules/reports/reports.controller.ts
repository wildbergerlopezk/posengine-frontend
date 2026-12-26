import { Controller, Get, Query, Res } from '@nestjs/common'
import type { Response } from 'express'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Roles } from '../../common/decorators/roles.decorator'
import { UserRole } from '../../generated/prisma/enums'
import { ReportRangeQueryDto } from './dto/report-range-query.dto'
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
