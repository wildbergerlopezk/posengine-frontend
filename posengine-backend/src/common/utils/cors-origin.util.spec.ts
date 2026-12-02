import { APP_CORS_ALLOWED_HEADERS, evaluateCorsOrigin, validateCorsConfiguration } from './cors-origin.util';

describe('cors-origin.util', () => {
  it('rejects missing or wildcard CORS_ORIGIN in production', () => {
    expect(() => validateCorsConfiguration({ isProd: true, corsOriginEnv: '' })).toThrow();
    expect(() => validateCorsConfiguration({ isProd: true, corsOriginEnv: '*' })).toThrow();
    expect(() =>
      validateCorsConfiguration({
        isProd: true,
        corsOriginEnv: 'http://tauri.localhost,tauri://localhost',
      }),
    ).not.toThrow();
  });

  it('allows only explicit Tauri origins in desktop production', () => {
    const corsOriginEnv = 'http://tauri.localhost,tauri://localhost';
    expect(evaluateCorsOrigin({ origin: 'http://tauri.localhost', isProd: true, corsOriginEnv })).toEqual({
      allowed: true,
    });
    expect(evaluateCorsOrigin({ origin: 'tauri://localhost', isProd: true, corsOriginEnv })).toEqual({
      allowed: true,
    });
    expect(evaluateCorsOrigin({ origin: 'http://evil.example', isProd: true, corsOriginEnv })).toMatchObject({
      allowed: false,
    });
  });

  it('includes Idempotency-Key in allowed CORS headers', () => {
    expect(APP_CORS_ALLOWED_HEADERS).toContain('Idempotency-Key');
  });
});
