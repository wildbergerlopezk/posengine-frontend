import { IsOptional, IsString, IsInt, Min, Max, IsDateString, IsBoolean } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiPropertyOptional } from '@nestjs/swagger'

export class CustomerPaymentFilterDto {
  @ApiPropertyOptional({ description: 'Filtrar pagos de un cliente puntual' })
  @IsOptional()
  @IsString()
  customerId?: string

  @ApiPropertyOptional({ description: 'Filtrar pagos aplicados a una venta puntual' })
  @IsOptional()
  @IsString()
  saleId?: string

  @ApiPropertyOptional({ example: '2026-08-01' })
  @IsOptional()
  @IsDateString()
  dateFrom?: string

  @ApiPropertyOptional({ example: '2026-08-31' })
  @IsOptional()
  @IsDateString()
  dateTo?: string

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number

  @ApiPropertyOptional({ description: 'Filtrar por pagos anulados o activos' })
  @IsOptional()
  @Transform(({ value }) =>
    value === true || value === 'true'
      ? true
      : value === false || value === 'false'
        ? false
        : value === '' || value === undefined
          ? undefined
          : value,
  )
  @IsBoolean()
  isVoided?: boolean
}
