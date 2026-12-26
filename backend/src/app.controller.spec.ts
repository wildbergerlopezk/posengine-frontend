import { ServiceUnavailableException } from '@nestjs/common';
jest.mock('./prisma/prisma.service', () => ({ PrismaService: class PrismaService {} }));
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController health', () => {
  const originalEnv = {
    databaseUrl: process.env.DATABASE_URL,
    desktop: process.env.POSENGINE_DESKTOP_INSTALLATION,
    expectedDb: process.env.POSENGINE_EXPECTED_DATABASE_NAME,
    expectedRole: process.env.POSENGINE_EXPECTED_DATABASE_ROLE,
    expectedPort: process.env.POSENGINE_EXPECTED_POSTGRES_PORT,
  };

  afterEach(() => {
    if (originalEnv.databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalEnv.databaseUrl;
    if (originalEnv.desktop === undefined) delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    else process.env.POSENGINE_DESKTOP_INSTALLATION = originalEnv.desktop;
    if (originalEnv.expectedDb === undefined) delete process.env.POSENGINE_EXPECTED_DATABASE_NAME;
    else process.env.POSENGINE_EXPECTED_DATABASE_NAME = originalEnv.expectedDb;
    if (originalEnv.expectedRole === undefined) delete process.env.POSENGINE_EXPECTED_DATABASE_ROLE;
    else process.env.POSENGINE_EXPECTED_DATABASE_ROLE = originalEnv.expectedRole;
    if (originalEnv.expectedPort === undefined) delete process.env.POSENGINE_EXPECTED_POSTGRES_PORT;
    else process.env.POSENGINE_EXPECTED_POSTGRES_PORT = originalEnv.expectedPort;
  });

  it('returns processId and database identity when PostgreSQL matches desktop installation', async () => {
    process.env.DATABASE_URL = 'postgresql://posengine_runtime:secret@127.0.0.1:54321/posengine?sslmode=disable';
    process.env.POSENGINE_DESKTOP_INSTALLATION = '1';
    process.env.POSENGINE_EXPECTED_DATABASE_NAME = 'posengine';
    process.env.POSENGINE_EXPECTED_DATABASE_ROLE = 'posengine_runtime';
    process.env.POSENGINE_EXPECTED_POSTGRES_PORT = '54321';

    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          databaseName: 'posengine',
          databaseRole: 'posengine_runtime',
          serverAddress: '127.0.0.1',
          serverPort: 54321,
        },
      ]),
    };
    const controller = new AppController(new AppService(), prisma as any);

    await expect(controller.health()).resolves.toEqual({
      status: 'ok',
      processId: process.pid,
      databaseName: 'posengine',
      databaseRole: 'posengine_runtime',
      serverAddress: '127.0.0.1',
      serverPort: 54321,
    });
  });

  it('rejects health when desktop PostgreSQL identity mismatches', async () => {
    process.env.DATABASE_URL = 'postgresql://posengine_runtime:secret@127.0.0.1:54321/posengine?sslmode=disable';
    process.env.POSENGINE_DESKTOP_INSTALLATION = '1';
    process.env.POSENGINE_EXPECTED_DATABASE_NAME = 'posengine';
    process.env.POSENGINE_EXPECTED_DATABASE_ROLE = 'posengine_runtime';
    process.env.POSENGINE_EXPECTED_POSTGRES_PORT = '54321';

    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          databaseName: 'other_db',
          databaseRole: 'posengine_runtime',
          serverAddress: '127.0.0.1',
          serverPort: 54321,
        },
      ]),
    };
    const controller = new AppController(new AppService(), prisma as any);

    await expect(controller.health()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('hides internal process and database metadata outside desktop mode', async () => {
    process.env.DATABASE_URL = 'postgresql://posengine_runtime:secret@127.0.0.1:54321/posengine?sslmode=disable';
    delete process.env.POSENGINE_DESKTOP_INSTALLATION;

    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          databaseName: 'posengine',
          databaseRole: 'posengine_runtime',
          serverAddress: '127.0.0.1',
          serverPort: 54321,
        },
      ]),
    };
    const controller = new AppController(new AppService(), prisma as any);

    await expect(controller.health()).resolves.toEqual({ status: 'ok' });
  });
});
