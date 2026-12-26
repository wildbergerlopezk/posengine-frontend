import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextData {
  requestId: string;
  tenantId?: string | null;
  userId?: string | null;
  method?: string;
  path?: string;
}

export const requestContextStorage = new AsyncLocalStorage<RequestContextData>();

export function getRequestContext(): RequestContextData | undefined {
  return requestContextStorage.getStore();
}

export function getRequestId(): string | undefined {
  return requestContextStorage.getStore()?.requestId;
}

export function setRequestContextUser(
  tenantId?: string | null,
  userId?: string | null,
): void {
  const store = requestContextStorage.getStore();
  if (!store) return;
  if (tenantId !== undefined) store.tenantId = tenantId;
  if (userId !== undefined) store.userId = userId;
}
