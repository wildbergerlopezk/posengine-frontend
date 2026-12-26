jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('./auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('./services/quick-pin.service', () => ({
  QuickPinService: class QuickPinService {},
  QUICK_PIN_COOKIE: 'posengine_quick_pin_device',
}));

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthController } from './auth.controller';
import { ReportFrontendErrorDto } from './dto/report-frontend-error.dto';

describe('AuthController security', () => {
  const originalSupervised = process.env.POSENGINE_SUPERVISED;
  const originalDesktop = process.env.POSENGINE_DESKTOP_INSTALLATION;

  afterEach(() => {
    if (originalSupervised === undefined) delete process.env.POSENGINE_SUPERVISED;
    else process.env.POSENGINE_SUPERVISED = originalSupervised;
    if (originalDesktop === undefined) delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    else process.env.POSENGINE_DESKTOP_INSTALLATION = originalDesktop;
  });

  const makeController = () => {
    const authService = {
      login: jest.fn().mockResolvedValue({ accessToken: 'a1', refreshToken: 'r1', user: { id: 'u1' } }),
      refreshToken: jest.fn().mockResolvedValue({ accessToken: 'a2', refreshToken: 'r2' }),
      logout: jest.fn().mockResolvedValue({ message: 'Sesión cerrada correctamente' }),
    };
    const quickPinService = {
      setup: jest.fn().mockResolvedValue({ enabled: true, deviceToken: 'raw-device-token' }),
    };
    const mailService = { sendErrorAlert: jest.fn().mockResolvedValue(undefined) };
    const controller = new AuthController(authService as any, quickPinService as any, mailService as any);
    return { controller, authService, quickPinService, mailService };
  };

  it('does not return raw deviceToken outside desktop runtime even if Origin spoofs tauri://localhost', async () => {
    delete process.env.POSENGINE_SUPERVISED;
    delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    const { controller } = makeController();
    const response = { cookie: jest.fn() } as any;

    const result = await controller.setupQuickPin(
      { id: 'user-1' } as any,
      { pin: '1234', currentPassword: 'secret' } as any,
      response,
    );

    expect(result).toEqual({ enabled: true, deviceAuthorizationDays: 30 });
    expect(result).not.toHaveProperty('deviceToken');
    expect(response.cookie).toHaveBeenCalled();
  });

  it('returns raw deviceToken when running inside desktop installation runtime', async () => {
    process.env.POSENGINE_DESKTOP_INSTALLATION = '1';
    const { controller } = makeController();
    const response = { cookie: jest.fn() } as any;

    const result = await controller.setupQuickPin(
      { id: 'user-1' } as any,
      { pin: '1234', currentPassword: 'secret' } as any,
      response,
    );

    expect(result).toEqual({
      enabled: true,
      deviceAuthorizationDays: 30,
      deviceToken: 'raw-device-token',
    });
  });

  it('validates ReportFrontendErrorDto and rejects non-string fields', async () => {
    const invalid = plainToInstance(ReportFrontendErrorDto, {
      errorMsg: 12345,
      stack: { nested: true },
    });
    const errors = await validate(invalid);
    expect(errors.length).toBeGreaterThanOrEqual(2);

    const valid = plainToInstance(ReportFrontendErrorDto, {
      errorMsg: 'Something broke',
      url: '/dashboard',
    });
    expect(await validate(valid)).toHaveLength(0);
  });

  it('sets HttpOnly refresh cookie on login, reads cookie fallback on refresh, and clears cookie on logout', async () => {
    const { controller, authService } = makeController();
    const response = { cookie: jest.fn() } as any;

    await controller.login({ email: 'a@b.com', password: 'pw' } as any, response);
    expect(response.cookie).toHaveBeenCalledWith(
      'posengine_refresh_token',
      'r1',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/auth' }),
    );

    await controller.refresh(
      {} as any,
      { headers: { cookie: 'posengine_refresh_token=r1' } } as any,
      response,
    );
    expect(authService.refreshToken).toHaveBeenCalledWith({ refreshToken: 'r1' });
    expect(response.cookie).toHaveBeenCalledWith(
      'posengine_refresh_token',
      'r2',
      expect.objectContaining({ httpOnly: true }),
    );

    await controller.logout(
      {} as any,
      { headers: { cookie: 'posengine_refresh_token=r2' } } as any,
      response,
    );
    expect(authService.logout).toHaveBeenCalledWith({ refreshToken: 'r2' });
    expect(response.cookie).toHaveBeenCalledWith(
      'posengine_refresh_token',
      '',
      expect.objectContaining({ httpOnly: true, maxAge: 0 }),
    );
  });
});
