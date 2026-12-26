import { RequestContextMiddleware, resolveIncomingRequestId } from './request-context.middleware';
import { getRequestContext, getRequestId, setRequestContextUser } from './request-context';
import { StructuredLoggerService } from '../logging/structured-logger.service';

describe('RequestContextMiddleware and StructuredLoggerService', () => {
  it('accepts safe incoming X-Request-ID and rejects malformed values', () => {
    expect(resolveIncomingRequestId('req_abc-123.4')).toBe('req_abc-123.4');
    const generated = resolveIncomingRequestId('bad header\r\nInjected: 1');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('propagates requestId and tenantId through AsyncLocalStorage and sets X-Request-ID header', () => {
    const middleware = new RequestContextMiddleware();
    const req: any = {
      headers: { 'x-request-id': 'trace-999' },
      method: 'POST',
      originalUrl: '/sales?token=secret',
    };
    const res: any = { setHeader: jest.fn() };
    let captured: any;

    middleware.use(req, res, () => {
      setRequestContextUser('tenant-42', 'user-7');
      captured = { ...getRequestContext(), idHelper: getRequestId() };
    });

    expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', 'trace-999');
    expect(req.requestId).toBe('trace-999');
    expect(captured).toEqual({
      requestId: 'trace-999',
      tenantId: 'tenant-42',
      userId: 'user-7',
      method: 'POST',
      path: '/sales',
      idHelper: 'trace-999',
    });
  });

  it('formats structured JSON log lines with requestId and tenantId from AsyncLocalStorage', () => {
    const middleware = new RequestContextMiddleware();
    const logger = new StructuredLoggerService('TestContext', { json: true });
    const req: any = { headers: { 'x-request-id': 'log-req-1' }, method: 'GET', url: '/products' };
    const res: any = { setHeader: jest.fn() };
    let line = '';

    middleware.use(req, res, () => {
      setRequestContextUser('tenant-abc', 'user-1');
      line = (logger as any).formatMessage('log', JSON.stringify({ event: 'test.event' }), '', '', '[TestContext] ', '');
    });

    const parsed = JSON.parse(line);
    expect(parsed).toMatchObject({
      level: 'log',
      context: 'TestContext',
      requestId: 'log-req-1',
      tenantId: 'tenant-abc',
      event: 'test.event',
    });
  });
});
