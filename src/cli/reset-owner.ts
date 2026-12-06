import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { MIN_PASSWORD_LENGTH } from '../auth/auth.constants';
import { OwnerNotProvisionedError } from '../auth/auth.repository';
import { AuthService } from '../auth/auth.service';
import { promptConfirmedPassword } from './hidden-prompt';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });

  try {
    const authService = app.get(AuthService);
    const password = await promptConfirmedPassword(
      'Enter replacement owner password',
      MIN_PASSWORD_LENGTH,
    );
    const { revokedSessionCount } =
      await authService.resetOwnerPassword(password);
    console.log(
      `Owner password reset successfully. Revoked ${revokedSessionCount} active session(s).`,
    );
  } catch (err: unknown) {
    if (err instanceof OwnerNotProvisionedError) {
      console.error(err.message);
      process.exitCode = 1;
    } else if (err instanceof Error) {
      console.error(`Password reset failed: ${err.message}`);
      process.exitCode = 1;
    } else {
      console.error('Password reset failed with an unknown error.');
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

void main();
