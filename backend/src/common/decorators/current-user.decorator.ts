import { createParamDecorator, ExecutionContext, ForbiddenException } from '@nestjs/common';

export interface AuthenticatedUser {
  id: string;
  email: string;
  tenantId: string | null;
  role: string;
  name: string;
  emailVerified: boolean;
  sessionId: string;
}

export function extractCurrentUser(
  data: keyof AuthenticatedUser | undefined,
  user: AuthenticatedUser | undefined,
) {
  if (data === 'tenantId') {
    if (!user?.tenantId) {
      throw new ForbiddenException('El usuario no tiene un negocio asignado.');
    }
    return user.tenantId;
  }

  return data ? user?.[data] : user;
}

export const CurrentUser = createParamDecorator(
  (data: keyof AuthenticatedUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    return extractCurrentUser(data, user);
  },
);
