import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { MIN_PASSWORD_LENGTH } from '../auth/auth.constants';
import { OwnerAlreadyProvisionedError } from '../auth/auth.repository';
import { AuthService } from '../auth/auth.service';
import { promptConfirmedPassword } from './hidden-prompt';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });

  try {
    const authService = app.get(AuthService);
    const password = await promptConfirmedPassword(
      'Enter new owner password',
      MIN_PASSWORD_LENGTH,
    );
    await authService.provisionOwner(password);
    console.log('Owner password provisioned successfully.');
  } catch (err: unknown) {
    if (err instanceof OwnerAlreadyProvisionedError) {
      console.error(err.message);
      process.exitCode = 1;
    } else if (err instanceof Error) {
      console.error(`Provisioning failed: ${err.message}`);
      process.exitCode = 1;
    } else {
      console.error('Provisioning failed with an unknown error.');
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

void main();
