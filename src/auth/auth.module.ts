import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { AuthGuard } from './guards/auth.guard';
import { CsrfMiddleware } from './middleware/csrf.middleware';
import { PasswordService } from './password.service';

@Module({
  controllers: [AuthController],
  providers: [
    PasswordService,
    AuthRepository,
    AuthService,
    AuthGuard,
    CsrfMiddleware,
  ],
  exports: [AuthService, AuthRepository, PasswordService, AuthGuard],
})
export class AuthModule {}
