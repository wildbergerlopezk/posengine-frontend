import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import { IsBoolean, IsIn, IsOptional } from 'class-validator'
import { ReportRangeQueryDto } from './report-range-query.dto'

export class ProductPerformanceQueryDto extends ReportRangeQueryDto {
  @ApiPropertyOptional({ enum: ['units', 'revenue'], default: 'units' })
  @IsOptional()
  @IsIn(['units', 'revenue'])
  sortBy?: 'units' | 'revenue' = 'units'

  @ApiPropertyOptional({ default: false, description: 'Incluir productos activos con stock > 0 y cero ventas en menos vendidos' })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === 'true' || value === '1') return true
    if (value === false || value === 'false' || value === '0') return false
    return value
  })
  @IsBoolean()
  includeZeroSales?: boolean = false
}
