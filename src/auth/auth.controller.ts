import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import type { SessionRecord } from '../database/schema';
import { AuthService } from './auth.service';
import { CurrentSession } from './decorators/current-session.decorator';
import { Public } from './decorators/public.decorator';

const loginBodySchema = z.object({
  password: z.string().min(1, 'Password is required'),
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: AppConfigService,
  ) {}

  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = loginBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Password is required');
    }

    const userAgent = req.headers['user-agent'];
    const { rawToken, session } = await this.authService.login(
      parsed.data.password,
      typeof userAgent === 'string' ? userAgent : undefined,
    );

    res.cookie(this.config.sessionCookieName, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/',
      maxAge: this.config.sessionTtlMs,
    });

    return {
      authenticated: true,
      session: {
        id: session.id,
        deviceLabel: session.deviceLabel,
        expiresAt: session.expiresAt,
      },
    };
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(@CurrentSession() session: SessionRecord) {
    return {
      authenticated: true,
      session: {
        id: session.id,
        deviceLabel: session.deviceLabel,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        lastSeenAt: session.lastSeenAt,
      },
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async logout(
    @CurrentSession() session: SessionRecord,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.logout(session.id);

    res.clearCookie(this.config.sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/',
    });

    return { ok: true };
  }
}
