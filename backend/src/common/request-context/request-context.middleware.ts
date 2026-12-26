import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { requestContextStorage } from './request-context';

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export function resolveIncomingRequestId(rawHeader: unknown): string {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = resolveIncomingRequestId(req.headers['x-request-id']);
    const cleanPath = (req.originalUrl || req.url || '').split('?')[0];

    (req as Request & { requestId?: string }).requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    requestContextStorage.run(
      {
        requestId,
        method: req.method,
        path: cleanPath,
      },
      () => next(),
    );
  }
}
