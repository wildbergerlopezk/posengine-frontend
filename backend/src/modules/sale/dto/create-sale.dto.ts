// src/sales/dto/create-sale.dto.ts
import {
  IsArray,
  ArrayNotEmpty,
  ValidateNested,
  IsString,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsOptional,
  Min,
  MaxLength,
  IsEnum,
  IsIn,
  ValidateIf,
} from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

import { PriceType, PaymentMethod } from '../../../generated/prisma/enums'

export class CreateSaleItemDto {
  @ApiProperty({ example: 'uuid-del-producto' })
  @IsString()
  @IsNotEmpty({ message: 'productId es requerido' })
  productId!: string

  @ApiProperty({
    example: 3,
    description: 'Cantidad vendida. Para productos por UNIT debe ser entero.',
  })
  @IsNumber({}, { message: 'quantity debe ser un número' })
  @IsPositive({ message: 'quantity debe ser mayor a 0' })
  quantity!: number

  @ApiProperty({
    example: 5000,
    description: 'Precio unitario de venta. No puede ser menor al precio base del producto.',
  })
  @IsNumber({}, { message: 'unitPrice debe ser un número' })
  @Min(0, { message: 'unitPrice no puede ser negativo' })
  unitPrice!: number

  @ApiPropertyOptional({ enum: PriceType, default: PriceType.PUBLIC })
  @IsEnum(PriceType)
  @IsOptional()
  priceType?: PriceType
}

export class CreateSalePaymentDto {
  @ApiProperty({ enum: [PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.TRANSFER] })
  @IsIn([PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.TRANSFER], {
    message: 'Cada pago mixto debe ser CASH, CARD o TRANSFER.',
  })
  method!: 'CASH' | 'CARD' | 'TRANSFER'

  @ApiProperty({ example: 50000 })
  @IsNumber({}, { message: 'amount debe ser un número' })
  @IsPositive({ message: 'amount debe ser mayor a 0' })
  amount!: number

  @ApiPropertyOptional({ example: 100000, description: 'Monto recibido en efectivo para calcular vuelto' })
  @IsNumber({}, { message: 'receivedAmount debe ser un número' })
  @IsPositive({ message: 'receivedAmount debe ser mayor a 0' })
  @IsOptional()
  receivedAmount?: number

  @ApiPropertyOptional({ example: 'OP-12345' })
  @IsString()
  @MaxLength(120)
  @IsOptional()
  reference?: string
}

export class CreateSaleDto {
  @ApiProperty({ type: [CreateSaleItemDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'La venta debe tener al menos un producto' })
  @ValidateNested({ each: true })
  @Type(() => CreateSaleItemDto)
  items!: CreateSaleItemDto[]

  @ApiPropertyOptional({ enum: PaymentMethod, default: PaymentMethod.CASH })
  @IsEnum(PaymentMethod)
  @IsOptional()
  paymentMethod?: PaymentMethod

  @ApiPropertyOptional({ description: 'Requerido si paymentMethod es CREDIT' })
  @ValidateIf((o) => o.paymentMethod === PaymentMethod.CREDIT)
  @IsString()
  @IsNotEmpty({ message: 'customerId es requerido para ventas a crédito' })
  customerId?: string

  @ApiPropertyOptional({
    example: 50000,
    description: 'Monto abonado al momento de la venta (seña). Si no se envía, se asume 0 en ventas a crédito.',
  })
  @IsNumber({}, { message: 'amountPaid debe ser un número' })
  @Min(0, { message: 'amountPaid no puede ser negativo' })
  @IsOptional()
  amountPaid?: number

  @ApiPropertyOptional({
    enum: [PaymentMethod.CASH, PaymentMethod.TRANSFER],
    description: 'Medio real del abono inicial. Requerido cuando amountPaid es mayor que 0 en una venta CREDIT.',
  })
  @ValidateIf(
    (o) =>
      o.paymentMethod === PaymentMethod.CREDIT &&
      typeof o.amountPaid === 'number' &&
      o.amountPaid > 0,
  )
  @IsIn([PaymentMethod.CASH, PaymentMethod.TRANSFER], {
    message: 'initialPaymentMethod debe ser CASH o TRANSFER cuando hay un abono inicial.',
  })
  initialPaymentMethod?: 'CASH' | 'TRANSFER'

  @ApiPropertyOptional({
    example: 5000,
    description: 'Descuento auditado aplicado al total de la venta (requiere discountReason si > 0).',
  })
  @IsNumber({}, { message: 'discountAmount debe ser un número' })
  @Min(0, { message: 'discountAmount no puede ser negativo' })
  @IsOptional()
  discountAmount?: number

  @ApiPropertyOptional({
    example: 'Promoción cliente frecuente',
    description: 'Motivo obligatorio cuando se aplica un descuento.',
  })
  @IsString()
  @MaxLength(200)
  @IsOptional()
  discountReason?: string

  @ApiPropertyOptional({
    type: [CreateSalePaymentDto],
    description: 'Pagos mixtos (1:N) para dividir una venta entre efectivo, tarjeta y transferencia.',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateSalePaymentDto)
  @IsOptional()
  payments?: CreateSalePaymentDto[]
}
