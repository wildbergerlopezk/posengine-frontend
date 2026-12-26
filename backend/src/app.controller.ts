import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';
import { Public } from './common/decorators/public.decorator';
import { Roles } from './common/decorators/roles.decorator';
import { UserRole } from './generated/prisma/enums';
import { CommercialOperationPolicy } from './common/commercial-operation-policy';
import { PrismaService } from './prisma/prisma.service';

@ApiTags('Application')
@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @Public()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('/health')
  @Public()
  async health() {
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{
          databaseName: string;
          databaseRole: string;
          serverAddress: string | null;
          serverPort: number | null;
        }>
      >`
        SELECT current_database() AS "databaseName",
               current_user AS "databaseRole",
               host(inet_server_addr()) AS "serverAddress",
               inet_server_port() AS "serverPort"
      `;
      const identity = rows[0];
      const databaseName = identity?.databaseName;
      const configuredDatabase = process.env.DATABASE_URL
        ? decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1))
        : '';
      if (!databaseName || !configuredDatabase || databaseName !== configuredDatabase) {
        throw new Error('Configured PostgreSQL database identity does not match.');
      }
      if (process.env.POSENGINE_DESKTOP_INSTALLATION === '1') {
        const expectedPort = Number(process.env.POSENGINE_EXPECTED_POSTGRES_PORT);
        if (
          databaseName !== process.env.POSENGINE_EXPECTED_DATABASE_NAME ||
          identity.databaseRole !== process.env.POSENGINE_EXPECTED_DATABASE_ROLE ||
          identity.serverAddress !== '127.0.0.1' ||
          !Number.isInteger(expectedPort) ||
          identity.serverPort !== expectedPort
        ) {
          throw new Error('PostgreSQL connection identity differs from the PosEngine installation.');
        }
      }

      if (process.env.POSENGINE_DESKTOP_INSTALLATION === '1') {
        return {
          status: 'ok',
          processId: process.pid,
          databaseName,
          databaseRole: identity.databaseRole,
          serverAddress: identity.serverAddress,
          serverPort: identity.serverPort,
        };
      }

      return {
        status: 'ok',
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
      });
    }
  }

  @Get('/commercial-operations/capabilities')
  @ApiBearerAuth('access-token')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  commercialOperationCapabilities() {
    return CommercialOperationPolicy.getCapabilities();
  }
}
