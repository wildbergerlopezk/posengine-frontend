const sendMail = jest.fn();
const createTransport = jest.fn(() => ({ sendMail }));

jest.mock('nodemailer', () => ({
  createTransport: (...args: any[]) => (createTransport as any)(...args),
}));

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail.service';

describe('MailService security', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    sendMail.mockResolvedValue({});
  });

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  const makeConfig = (values: Record<string, string | number | undefined>) =>
    ({
      get: jest.fn((key: string) => values[key]),
    }) as unknown as ConfigService;

  it('does not log reset or verification tokens when NODE_ENV=production and SMTP is unset', async () => {
    process.env.NODE_ENV = 'production';
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const service = new MailService(
      makeConfig({ NODE_ENV: 'production', FRONTEND_URL: 'https://app.example.com' }),
    );
    await service.sendPasswordReset('user@example.com', 'SECRET_RESET_TOKEN', 'Acme');
    await service.sendVerificationEmail('user@example.com', 'SECRET_VERIFY_TOKEN', 'Acme');

    expect(logSpy).not.toHaveBeenCalled();
    const warnText = warnSpy.mock.calls.flat().join(' ');
    expect(warnText).not.toContain('SECRET_RESET_TOKEN');
    expect(warnText).not.toContain('SECRET_VERIFY_TOKEN');

    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('escapes HTML in tenantName and enables secure transport for port 465', async () => {
    const service = new MailService(
      makeConfig({
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: 465,
        SMTP_USER: 'mailer',
        SMTP_PASS: 'secret',
        MAIL_FROM: 'noreply@example.com',
        FRONTEND_URL: 'https://app.example.com',
      }),
    );

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 465,
        secure: true,
      }),
    );

    await service.sendPasswordReset(
      'user@example.com',
      'tok+1/2',
      '<script>alert(1)</script>',
    );

    const html = sendMail.mock.calls[0][0].html as string;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('token=tok%2B1%2F2');
  });

  it('respects explicit SMTP_SECURE override and strips CRLF in error alert subjects', async () => {
    const service = new MailService(
      makeConfig({
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: 587,
        SMTP_SECURE: 'true',
        SMTP_USER: 'mailer',
        SMTP_PASS: 'secret',
        MAIL_FROM: 'noreply@example.com',
        ERROR_ALERT_RECIPIENTS: 'ops@example.com',
      }),
    );

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 587,
        secure: true,
      }),
    );

    await service.sendErrorAlert('Line 1\r\nBcc: attacker@evil.com', '<p>err</p>');
    expect(sendMail.mock.calls[0][0].subject).toBe(
      '[Error PosEngine] Line 1 Bcc: attacker@evil.com',
    );
  });
});
