import { ForbiddenException, Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AppConfigService } from '../../config/app-config.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  constructor(private readonly config: AppConfigService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const requestOrigin = this.extractRequestOrigin(req);
    if (requestOrigin && !this.config.allowedOrigins.has(requestOrigin)) {
      throw new ForbiddenException('Cross-origin request rejected');
    }

    next();
  }

  private extractRequestOrigin(req: Request): string | null {
    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      return originHeader;
    }

    const refererHeader = req.headers.referer;
    if (typeof refererHeader === 'string' && refererHeader.length > 0) {
      try {
        return new URL(refererHeader).origin;
      } catch {
        return 'invalid-origin';
      }
    }

    return null;
  }
}
