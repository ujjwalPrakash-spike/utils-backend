import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from './env.schema';

@Injectable()
export class AppConfigService {
  private readonly allowedOriginsSet: Set<string>;

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {
    const rawOrigins = this.configService.get('ALLOWED_ORIGINS', {
      infer: true,
    });
    this.allowedOriginsSet = new Set(
      rawOrigins
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    );
  }

  get nodeEnv(): EnvConfig['NODE_ENV'] {
    return this.configService.get('NODE_ENV', { infer: true });
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get port(): number {
    return this.configService.get('PORT', { infer: true });
  }

  get postgres() {
    return {
      host: this.configService.get('POSTGRES_HOST', { infer: true }),
      port: this.configService.get('POSTGRES_PORT', { infer: true }),
      user: this.configService.get('POSTGRES_USER', { infer: true }),
      password: this.configService.get('POSTGRES_PASSWORD', { infer: true }),
      database: this.configService.get('POSTGRES_DB', { infer: true }),
    };
  }

  get allowedOrigins(): Set<string> {
    return this.allowedOriginsSet;
  }

  get sessionCookieName(): string {
    return this.configService.get('SESSION_COOKIE_NAME', { infer: true });
  }

  get sessionTtlMs(): number {
    const days = this.configService.get('SESSION_TTL_DAYS', { infer: true });
    return days * 24 * 60 * 60 * 1000;
  }

  get loginThrottleLimit(): number {
    return this.configService.get('LOGIN_THROTTLE_LIMIT', { infer: true });
  }

  get loginThrottleTtlMs(): number {
    return this.configService.get('LOGIN_THROTTLE_TTL_MS', { infer: true });
  }

  get gemini() {
    return {
      apiKey: this.configService.get('GEMINI_API_KEY', { infer: true }),
      model: this.configService.get('GEMINI_MODEL', { infer: true }),
      timeoutMs: this.configService.get('GEMINI_TIMEOUT_MS', { infer: true }),
    };
  }

  get hagenRetryBaseMs(): number {
    return this.configService.get('HAGEN_RETRY_BASE_MS', { infer: true });
  }

  get hagenLeaseMs(): number {
    return this.configService.get('HAGEN_LEASE_MS', { infer: true });
  }

  get hagenPythonEnabled(): boolean {
    return (
      this.configService.get('HAGEN_PYTHON_ENABLED', { infer: true }) === 'true'
    );
  }

  get hagenQueryCredentials() {
    const user = this.configService.get('HAGEN_QUERY_USER', { infer: true });
    const password = this.configService.get('HAGEN_QUERY_PASSWORD', {
      infer: true,
    });
    return user && password ? { user, password } : null;
  }
}
