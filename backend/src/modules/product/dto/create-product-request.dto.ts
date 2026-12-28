import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'

export class CreateProductRequestDto {
  @ApiProperty({ example: 'Aceite 20W50 1L', description: 'Nombre del producto preguntado por clientes' })
  @IsString()
  @IsNotEmpty({ message: 'El nombre del producto es obligatorio.' })
  @MaxLength(160)
  name!: string

  @ApiPropertyOptional({ example: 'Lo pidieron 2 mecánicos esta semana' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string
}
