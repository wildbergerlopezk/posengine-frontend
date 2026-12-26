jest.mock('../src/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('../src/generated/prisma/client', () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code = '';
    },
    PrismaClientValidationError: class PrismaClientValidationError extends Error {},
    PrismaClientUnknownRequestError: class PrismaClientUnknownRequestError extends Error {},
  },
}));
jest.mock('../src/modules/auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('../src/modules/auth/services/quick-pin.service', () => ({
  QuickPinService: class QuickPinService {},
  QUICK_PIN_COOKIE: 'posengine_quick_pin_device',
}));

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import helmet from 'helmet';
import request from 'supertest';
import { AppController } from '../src/app.controller';
import { AppService } from '../src/app.service';
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';
import { MailService } from '../src/common/mail/mail.service';
import { UserRole } from '../src/generated/prisma/enums';
import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthService } from '../src/modules/auth/auth.service';
import { RolesGuard } from '../src/modules/auth/guards/roles.guard';
import { QuickPinService } from '../src/modules/auth/services/quick-pin.service';
import { CashSessionController } from '../src/modules/cash-session/cash-session.controller';
import { CashSessionService } from '../src/modules/cash-session/cash-session.service';
import { CustomerController } from '../src/modules/customer/customer.controller';
import { CustomerService } from '../src/modules/customer/customer.service';
import { CustomerPaymentController } from '../src/modules/customer-payment/customer-payment.controller';
import { CustomerPaymentService } from '../src/modules/customer-payment/customer-payment.service';
import { ProductController } from '../src/modules/product/product.controller';
import { ProductService } from '../src/modules/product/product.service';
import { ReportsController } from '../src/modules/reports/reports.controller';
import { ReportsService } from '../src/modules/reports/reports.service';
import { SaleController } from '../src/modules/sale/controllers/sale.controller';
import { SaleService } from '../src/modules/sale/services/sale.service';
import { UserController } from '../src/modules/user/user.controller';
import { UserService } from '../src/modules/user/user.service';
import { CashSessionGuard } from '../src/common/guards/cash-session.guard';
import { PrismaService } from '../src/prisma/prisma.service';

const TOKENS: Record<string, any> = {
  admin: {
    id: 'user-admin',
    email: 'admin@example.com',
    tenantId: 'tenant-1',
    role: UserRole.ADMIN,
    name: 'Admin',
    emailVerified: true,
    sessionId: 'sid-1',
  },
  cashier: {
    id: 'user-cashier',
    email: 'cashier@example.com',
    tenantId: 'tenant-1',
    role: UserRole.CASHIER,
    name: 'Cashier',
    emailVerified: true,
    sessionId: 'sid-2',
  },
  'no-role': {
    id: 'user-basic',
    email: 'basic@example.com',
    tenantId: 'tenant-1',
    role: 'USER',
    name: 'Basic',
    emailVerified: true,
    sessionId: 'sid-4',
  },
  'no-tenant': {
    id: 'user-super',
    email: 'super@example.com',
    tenantId: null,
    role: UserRole.SUPERADMIN,
    name: 'Super',
    emailVerified: true,
    sessionId: 'sid-3',
  },
};

class TestJwtGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedException('Acceso no autorizado.');
    }
    const token = auth.slice('Bearer '.length).trim();
    const user = TOKENS[token];
    if (!user) throw new UnauthorizedException('Acceso no autorizado.');
    req.user = user;
    return true;
  }
}

describe('PosEngine HTTP E2E', () => {
  let app: INestApplication;
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    POSENGINE_DESKTOP_INSTALLATION: process.env.POSENGINE_DESKTOP_INSTALLATION,
    POSENGINE_EXPECTED_DATABASE_NAME: process.env.POSENGINE_EXPECTED_DATABASE_NAME,
    POSENGINE_EXPECTED_DATABASE_ROLE: process.env.POSENGINE_EXPECTED_DATABASE_ROLE,
    POSENGINE_EXPECTED_POSTGRES_PORT: process.env.POSENGINE_EXPECTED_POSTGRES_PORT,
    POSENGINE_SUPERVISED: process.env.POSENGINE_SUPERVISED,
  };

  const prismaMock = {
    $queryRaw: jest.fn(),
  };
  const customerServiceMock = {
    findAll: jest.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 250,
      limit: 15,
      creditEnabledCount: 0,
    }),
  };
  const cashSessionServiceMock = {
    getHistory: jest.fn().mockResolvedValue([]),
  };
  const productServiceMock = {
    getPriceHistory: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 10 }),
  };
  const quickPinServiceMock = {
    setup: jest.fn().mockResolvedValue({ enabled: true, deviceToken: 'secret-device-token' }),
  };
  const mailServiceMock = {
    sendErrorAlert: jest.fn().mockResolvedValue(undefined),
  };
  const authServiceMock = {
    login: jest.fn().mockResolvedValue({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      user: { id: 'user-admin', role: UserRole.ADMIN },
    }),
    refreshToken: jest.fn().mockResolvedValue({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    }),
    logout: jest.fn().mockResolvedValue({ message: 'Sesión cerrada' }),
  };
  const saleServiceMock = {
    create: jest.fn().mockResolvedValue({ id: 'sale-1' }),
    findAll: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };
  const customerPaymentServiceMock = {
    create: jest.fn().mockResolvedValue({ id: 'pay-1' }),
    voidPayment: jest.fn().mockResolvedValue({ id: 'pay-1', isVoided: true }),
  };
  const userServiceMock = {
    findAll: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockResolvedValue({ id: 'user-2' }),
  };
  const reportsServiceMock = {
    getSalesSummary: jest.fn().mockResolvedValue({ totals: {} }),
  };
  const cashSessionGuardMock: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      req.cashSession = { id: 'session-1' };
      return true;
    },
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgresql://posengine_runtime:pw@127.0.0.1:54321/posengine';
    delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    delete process.env.POSENGINE_SUPERVISED;

    prismaMock.$queryRaw.mockResolvedValue([
      {
        databaseName: 'posengine',
        databaseRole: 'posengine_runtime',
        serverAddress: '127.0.0.1',
        serverPort: 54321,
      },
    ]);

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }])],
      controllers: [
        AppController,
        AuthController,
        CustomerController,
        CustomerPaymentController,
        CashSessionController,
        ProductController,
        ReportsController,
        SaleController,
        UserController,
      ],
      providers: [
        AppService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AuthService, useValue: authServiceMock },
        { provide: QuickPinService, useValue: quickPinServiceMock },
        { provide: MailService, useValue: mailServiceMock },
        { provide: CustomerService, useValue: customerServiceMock },
        { provide: CustomerPaymentService, useValue: customerPaymentServiceMock },
        { provide: CashSessionService, useValue: cashSessionServiceMock },
        { provide: ProductService, useValue: productServiceMock },
        { provide: ReportsService, useValue: reportsServiceMock },
        { provide: SaleService, useValue: saleServiceMock },
        { provide: UserService, useValue: userServiceMock },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        {
          provide: APP_GUARD,
          useFactory: (reflector: Reflector) => new TestJwtGuard(reflector),
          inject: [Reflector],
        },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(CashSessionGuard)
      .useValue(cashSessionGuardMock)
      .compile();

    app = moduleRef.createNestApplication();
    const httpAdapter = app.getHttpAdapter().getInstance();
    httpAdapter.disable('x-powered-by');
    app.use(
      helmet({
        crossOriginResourcePolicy: { policy: 'cross-origin' },
        contentSecurityPolicy: false,
      }),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('GET /health returns minimal status with Helmet headers and without x-powered-by outside desktop mode', async () => {
    delete process.env.POSENGINE_DESKTOP_INSTALLATION;

    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('GET /health returns DB identity when POSENGINE_DESKTOP_INSTALLATION=1', async () => {
    process.env.POSENGINE_DESKTOP_INSTALLATION = '1';
    process.env.POSENGINE_EXPECTED_DATABASE_NAME = 'posengine';
    process.env.POSENGINE_EXPECTED_DATABASE_ROLE = 'posengine_runtime';
    process.env.POSENGINE_EXPECTED_POSTGRES_PORT = '54321';

    try {
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body).toEqual({
        status: 'ok',
        processId: process.pid,
        databaseName: 'posengine',
        databaseRole: 'posengine_runtime',
        serverAddress: '127.0.0.1',
        serverPort: 54321,
      });
    } finally {
      delete process.env.POSENGINE_DESKTOP_INSTALLATION;
      delete process.env.POSENGINE_EXPECTED_DATABASE_NAME;
      delete process.env.POSENGINE_EXPECTED_DATABASE_ROLE;
      delete process.env.POSENGINE_EXPECTED_POSTGRES_PORT;
    }
  });

  it('POST /auth/report-frontend-error validates DTO and rate-limits after 5 requests', async () => {
    const server = app.getHttpServer();

    const invalid = await request(server)
      .post('/auth/report-frontend-error')
      .send({ errorMsg: 123 })
      .expect(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');

    // First invalid call counts toward the 5/min throttle window, so send 4 valid then expect 429.
    for (let i = 0; i < 4; i += 1) {
      const ok = await request(server)
        .post('/auth/report-frontend-error')
        .send({ errorMsg: `Error ${i}` })
        .expect(200);
      expect(ok.body).toEqual({ success: true });
    }

    const limited = await request(server)
      .post('/auth/report-frontend-error')
      .send({ errorMsg: 'Too many' })
      .expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
  });

  it('GET /customers without token returns 401 with X-Request-ID', async () => {
    const res = await request(app.getHttpServer()).get('/customers').expect(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('GET /commercial-operations/capabilities denies unauthorized roles with 403', async () => {
    const res = await request(app.getHttpServer())
      .get('/commercial-operations/capabilities')
      .set('Authorization', 'Bearer cashier')
      .expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('GET /customers denies authenticated user with tenantId=null with 403', async () => {
    const res = await request(app.getHttpServer())
      .get('/customers')
      .set('Authorization', 'Bearer no-tenant')
      .expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('validates pagination and history query DTOs over HTTP', async () => {
    const server = app.getHttpServer();

    await request(server)
      .get('/customers?page=250&limit=15')
      .set('Authorization', 'Bearer admin')
      .expect(200);

    await request(server)
      .get('/customers?limit=101')
      .set('Authorization', 'Bearer admin')
      .expect(400);

    await request(server)
      .get('/cash-sessions/history?year=abc&month=13')
      .set('Authorization', 'Bearer admin')
      .expect(400);

    await request(server)
      .get('/product/prod-1/price-history?limit=500')
      .set('Authorization', 'Bearer admin')
      .expect(400);
  });

  it('POST /auth/quick-pin/setup hides raw deviceToken even if Origin spoofs tauri://localhost', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/quick-pin/setup')
      .set('Authorization', 'Bearer admin')
      .set('Origin', 'tauri://localhost')
      .send({ password: 'secret', pin: '123456', confirmPin: '123456' })
      .expect(200);

    expect(res.body).toEqual({ enabled: true, deviceAuthorizationDays: 30 });
    expect(res.body).not.toHaveProperty('deviceToken');
  });

  it('enforces CASHIER RBAC over HTTP (allows POS operations, denies admin-only endpoints)', async () => {
    const server = app.getHttpServer();

    await request(server)
      .get('/customers')
      .set('Authorization', 'Bearer cashier')
      .expect(200);

    await request(server)
      .post('/sales')
      .set('Authorization', 'Bearer cashier')
      .send({
        paymentMethod: 'CASH',
        items: [
          {
            productId: '11111111-1111-4111-8111-111111111111',
            quantity: 1,
            unitPrice: 1000,
            priceType: 'PUBLIC',
          },
        ],
      })
      .expect(201);

    await request(server)
      .post('/customer-payments')
      .set('Authorization', 'Bearer cashier')
      .send({
        customerId: '22222222-2222-4222-8222-222222222222',
        amount: 5000,
        paymentMethod: 'CASH',
      })
      .expect(201);

    const deniedRequests: Array<() => request.Test> = [
      () => request(server).delete('/customers/cust-1').set('Authorization', 'Bearer cashier'),
      () => request(server).patch('/product/prod-1').set('Authorization', 'Bearer cashier').send({ salePrice: 99 }),
      () => request(server).delete('/product/prod-1').set('Authorization', 'Bearer cashier'),
      () => request(server).post('/customer-payments/pay-1/void').set('Authorization', 'Bearer cashier').send({ reason: 'test' }),
      () => request(server).get('/users').set('Authorization', 'Bearer cashier'),
      () => request(server).post('/users').set('Authorization', 'Bearer cashier').send({ name: 'X', email: 'x@example.com', password: 'password123', role: 'CASHIER' }),
      () => request(server).get('/reports/sales-summary').set('Authorization', 'Bearer cashier'),
    ];

    for (const makeRequest of deniedRequests) {
      const res = await makeRequest().expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
  });

  it('sets, rotates via cookie-only body, and clears HttpOnly posengine_refresh_token cookie', async () => {
    const server = app.getHttpServer();

    const loginRes = await request(server)
      .post('/auth/login')
      .send({ email: 'admin@example.com', password: 'password123' })
      .expect(200);

    const loginCookies = loginRes.headers['set-cookie'] as unknown as string[];
    const refreshCookie = loginCookies?.find((c) => c.startsWith('posengine_refresh_token='));
    expect(refreshCookie).toBeTruthy();
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('Path=/auth');
    expect(refreshCookie).toContain('SameSite=Lax');
    expect(refreshCookie).toContain('posengine_refresh_token=refresh-1');

    const refreshRes = await request(server)
      .post('/auth/refresh')
      .set('Cookie', 'posengine_refresh_token=refresh-1')
      .send({})
      .expect(200);

    expect(authServiceMock.refreshToken).toHaveBeenCalledWith({ refreshToken: 'refresh-1' });
    const rotatedCookies = refreshRes.headers['set-cookie'] as unknown as string[];
    const rotatedCookie = rotatedCookies?.find((c) => c.startsWith('posengine_refresh_token='));
    expect(rotatedCookie).toContain('posengine_refresh_token=refresh-2');

    const logoutRes = await request(server)
      .post('/auth/logout')
      .set('Cookie', 'posengine_refresh_token=refresh-2')
      .send({})
      .expect(200);

    expect(authServiceMock.logout).toHaveBeenCalledWith({ refreshToken: 'refresh-2' });
    const logoutCookies = logoutRes.headers['set-cookie'] as unknown as string[];
    const clearedCookie = logoutCookies?.find((c) => c.startsWith('posengine_refresh_token='));
    expect(clearedCookie).toMatch(/Max-Age=0|Expires=/i);
  });
});
