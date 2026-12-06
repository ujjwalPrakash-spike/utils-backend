import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';
import type { OwnerCredential, SessionRecord } from '../database/schema';
import { DEVICE_LABEL_MAX_LENGTH } from './auth.constants';
import { AuthRepository } from './auth.repository';
import { PasswordService } from './password.service';

export interface LoginResult {
  rawToken: string;
  session: SessionRecord;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly authRepository: AuthRepository,
    private readonly passwordService: PasswordService,
    private readonly config: AppConfigService,
  ) {}

  async login(password: string, rawDeviceLabel?: string): Promise<LoginResult> {
    const owner = await this.authRepository.findOwnerCredential();
    if (!owner) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isValid = await this.passwordService.verifyPassword(
      owner.passwordHash,
      password,
    );
    if (!isValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenDigest = this.digestToken(rawToken);
    const expiresAt = new Date(Date.now() + this.config.sessionTtlMs);
    const deviceLabel = this.normalizeDeviceLabel(rawDeviceLabel);

    const session =
      await this.authRepository.createSessionIfCredentialUnchanged({
        expectedPasswordHash: owner.passwordHash,
        expectedUpdatedAt: owner.updatedAt,
        tokenDigest,
        deviceLabel,
        expiresAt,
      });

    if (!session) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return { rawToken, session };
  }

  async authenticateToken(rawToken: string): Promise<SessionRecord | null> {
    if (!rawToken || typeof rawToken !== 'string') {
      return null;
    }

    const tokenDigest = this.digestToken(rawToken);
    const session =
      await this.authRepository.findActiveSessionByDigest(tokenDigest);
    if (!session) {
      return null;
    }

    await this.authRepository.touchSession(session.id);
    return session;
  }

  async logout(sessionId: string): Promise<void> {
    await this.authRepository.revokeSessionById(sessionId);
  }

  async provisionOwner(password: string): Promise<OwnerCredential> {
    const passwordHash = await this.passwordService.hashPassword(password);
    return this.authRepository.provisionOwner(passwordHash);
  }

  async resetOwnerPassword(
    password: string,
  ): Promise<{ owner: OwnerCredential; revokedSessionCount: number }> {
    const passwordHash = await this.passwordService.hashPassword(password);
    return this.authRepository.resetOwnerAndRevokeAllSessions(passwordHash);
  }

  private digestToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private normalizeDeviceLabel(rawLabel?: string): string | null {
    if (!rawLabel) {
      return null;
    }
    const trimmed = rawLabel.trim();
    if (!trimmed) {
      return null;
    }
    return trimmed.slice(0, DEVICE_LABEL_MAX_LENGTH);
  }
}
