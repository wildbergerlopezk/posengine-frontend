import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { UserRole } from '../../../generated/prisma/enums';

export class CreateUserDto {
  @ApiProperty({ example: 'Juan Cajero' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'cajero@minegocio.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'ClaveSegura123!' })
  @IsString()
  @MinLength(8, { message: 'La contraseña debe tener al menos 8 caracteres.' })
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({ enum: [UserRole.CASHIER, UserRole.ADMIN], default: UserRole.CASHIER })
  @IsOptional()
  @IsIn([UserRole.CASHIER, UserRole.ADMIN], {
    message: 'El rol debe ser CASHIER o ADMIN.',
  })
  role?: 'CASHIER' | 'ADMIN';
}
