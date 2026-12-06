import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { MIN_PASSWORD_LENGTH } from './auth.constants';

@Injectable()
export class PasswordService {
  validatePasswordPolicy(password: string): void {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      );
    }
  }

  async hashPassword(password: string): Promise<string> {
    this.validatePasswordPolicy(password);
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });
  }

  async verifyPassword(hash: string, password: string): Promise<boolean> {
    if (!hash || !password) {
      return false;
    }
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }
}
