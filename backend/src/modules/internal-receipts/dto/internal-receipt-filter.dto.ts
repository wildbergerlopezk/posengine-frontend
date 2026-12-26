import { IsOptional, IsString, IsDateString, IsBoolean, IsInt, Min, Max } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiPropertyOptional } from '@nestjs/swagger'

export class InternalReceiptFilterDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  saleId?: string

  @ApiPropertyOptional({ description: 'Filtra por comprobantes anulados o no' })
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
  voided?: boolean

  @ApiPropertyOptional({ example: '2026-07-01' })
  @IsOptional()
  @IsDateString()
  dateFrom?: string

  @ApiPropertyOptional({ example: '2026-07-31' })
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
}
