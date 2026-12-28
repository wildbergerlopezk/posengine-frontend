import { ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'
import { ProductRequestStatus } from '../../../generated/prisma/enums'

export class ProductRequestFilterDto {
  @ApiPropertyOptional({ enum: ['ALL', ...Object.values(ProductRequestStatus)], default: 'ALL' })
  @IsOptional()
  @IsIn(['ALL', ...Object.values(ProductRequestStatus)])
  status?: 'ALL' | ProductRequestStatus = 'ALL'

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20
}
