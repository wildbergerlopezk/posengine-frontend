import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'
import { ProductRequestStatus } from '../../../generated/prisma/enums'

export class UpdateProductRequestDto {
  @ApiPropertyOptional({ example: 'Aceite 20W50 1L' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string

  @ApiPropertyOptional({ example: 'Traer en la próxima compra al proveedor' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string

  @ApiPropertyOptional({ enum: ProductRequestStatus })
  @IsOptional()
  @IsEnum(ProductRequestStatus)
  status?: ProductRequestStatus
}
