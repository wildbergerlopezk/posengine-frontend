import { ConsoleLogger, Injectable, LogLevel } from '@nestjs/common';
import { getRequestContext } from '../request-context/request-context';

@Injectable()
export class StructuredLoggerService extends ConsoleLogger {
  private readonly jsonMode: boolean;

  constructor(context?: string, options?: { json?: boolean }) {
    super(context ?? 'PosEngine');
    this.jsonMode =
      options?.json ??
      (process.env.LOG_FORMAT === 'json' ||
        process.env.NODE_ENV === 'production');
  }

  protected formatMessage(
    logLevel: LogLevel,
    message: unknown,
    pidMessage: string,
    formattedLogLevel: string,
    contextMessage: string,
    timestampDiff: string,
  ): string {
    const reqCtx = getRequestContext();
    if (!this.jsonMode) {
      const correlation = reqCtx?.requestId
        ? `[req:${reqCtx.requestId.slice(0, 8)}${reqCtx.tenantId ? ` tenant:${reqCtx.tenantId.slice(0, 8)}` : ''}] `
        : '';
      return super.formatMessage(
        logLevel,
        typeof message === 'string' ? `${correlation}${message}` : message,
        pidMessage,
        formattedLogLevel,
        contextMessage,
        timestampDiff,
      );
    }

    const cleanContext = contextMessage.replace(/[[\]\s]/g, '') || this.context || 'Application';
    const payload: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level: logLevel,
      context: cleanContext,
      requestId: reqCtx?.requestId ?? null,
      tenantId: reqCtx?.tenantId ?? null,
    };

    if (typeof message === 'string') {
      try {
        const parsed = JSON.parse(message);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          Object.assign(payload, parsed);
        } else {
          payload.message = message;
        }
      } catch {
        payload.message = message;
      }
    } else if (message && typeof message === 'object') {
      Object.assign(payload, message as Record<string, unknown>);
    } else {
      payload.message = String(message);
    }

    return `${JSON.stringify(payload)}\n`;
  }
}
