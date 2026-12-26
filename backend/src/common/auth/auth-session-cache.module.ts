import { Global, Module } from '@nestjs/common';
import { AuthSessionCacheService } from './auth-session-cache.service';

@Global()
@Module({
  providers: [AuthSessionCacheService],
  exports: [AuthSessionCacheService],
})
export class AuthSessionCacheModule {}
