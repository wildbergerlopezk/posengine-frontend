import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { UserRole } from '../../../generated/prisma/enums';

export class UpdateUserRoleDto {
  @ApiProperty({ enum: [UserRole.CASHIER, UserRole.ADMIN] })
  @IsIn([UserRole.CASHIER, UserRole.ADMIN], {
    message: 'El rol debe ser CASHIER o ADMIN.',
  })
  role!: 'CASHIER' | 'ADMIN';
}
