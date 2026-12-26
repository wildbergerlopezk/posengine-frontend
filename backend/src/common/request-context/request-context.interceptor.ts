import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { Request, Response } from 'express';
import { getRequestContext, setRequestContextUser } from './request-context';

interface RequestWithUser extends Request {
  requestId?: string;
  user?: {
    id?: string;
    tenantId?: string | null;
  };
}

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithUser>();
    const response = http.getResponse<Response>();
    const startedAt = Date.now();

    if (request.user) {
      setRequestContextUser(request.user.tenantId ?? null, request.user.id ?? null);
    }

    return next.handle().pipe(
      tap({
        next: () => {
          if (request.user) {
            setRequestContextUser(request.user.tenantId ?? null, request.user.id ?? null);
          }
          const ctx = getRequestContext();
          const path = (request.originalUrl || request.url || '').split('?')[0];
          if (path === '/health') return;
          this.logger.log(
            JSON.stringify({
              event: 'http.request.completed',
              requestId: ctx?.requestId ?? request.requestId ?? null,
              tenantId: ctx?.tenantId ?? request.user?.tenantId ?? null,
              method: request.method,
              path,
              statusCode: response.statusCode,
              durationMs: Date.now() - startedAt,
            }),
          );
        },
      }),
    );
  }
}
