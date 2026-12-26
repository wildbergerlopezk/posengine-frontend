import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class RefreshTokenDto {
  @ApiPropertyOptional({ description: 'Refresh token entregado en el login (opcional si se envía cookie HttpOnly)' })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}
