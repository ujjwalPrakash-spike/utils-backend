import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { SessionRecord } from '../../database/schema';

export interface AuthenticatedRequest extends Request {
  session?: SessionRecord;
}

export const CurrentSession = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SessionRecord => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.session) {
      throw new Error('CurrentSession used without an authenticated session');
    }
    return request.session;
  },
);
