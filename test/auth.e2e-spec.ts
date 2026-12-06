import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { eq } from 'drizzle-orm';
import helmet from 'helmet';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  AuthRepository,
  OwnerAlreadyProvisionedError,
} from '../src/auth/auth.repository';
import { AuthService } from '../src/auth/auth.service';
import { AppConfigService } from '../src/config/app-config.service';
import { DatabaseService } from '../src/database/database.service';
import { runMigrations, getDbOptionsFromEnv } from '../src/database/migrate';
import { ownerCredentials, sessions } from '../src/database/schema';
import { assertTestDatabase, resolveTestDatabaseName } from './test-db.helper';

const TEST_DB = resolveTestDatabaseName();
process.env.POSTGRES_DB = TEST_DB;
process.env.NODE_ENV = 'test';
process.env.LOGIN_THROTTLE_LIMIT = '10';
process.env.LOGIN_THROTTLE_TTL_MS = '60000';

const INITIAL_PASSWORD = 'dockstation-test-password-1';
const RESET_PASSWORD = 'dockstation-test-password-2';

async function createTestApp(): Promise<INestApplication<App>> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication();
  app.use(helmet());
  app.use(cookieParser());
  await app.init();
  return app;
}

interface AuthSessionBody {
  authenticated: boolean;
  session: {
    id: string;
    deviceLabel: string | null;
  };
}

function extractCookie(setCookieHeader: string[] | string | undefined): string {
  const cookies = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  if (cookies.length === 0) {
    throw new Error('Expected Set-Cookie header to be present');
  }
  return cookies[0].split(';')[0];
}

describe('Single-owner authentication (e2e)', () => {
  let app: INestApplication<App>;
  let database: DatabaseService;
  let authService: AuthService;

  beforeAll(async () => {
    await runMigrations(getDbOptionsFromEnv(TEST_DB));
  });

  beforeEach(async () => {
    assertTestDatabase(process.env.POSTGRES_DB);
    app = await createTestApp();
    database = app.get(DatabaseService);
    authService = app.get(AuthService);

    await database.db.delete(sessions);
    await database.db.delete(ownerCredentials);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('keeps an unprovisioned installation locked and rejects anonymous access', async () => {
    await request(app.getHttpServer()).get('/').expect(401);
    await request(app.getHttpServer()).get('/auth/me').expect(401);

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: INITIAL_PASSWORD })
      .expect(401);

    const sessionRows = await database.db.select().from(sessions);
    expect(sessionRows).toHaveLength(0);
  });

  it('enforces at most one owner even under concurrent provisioning', async () => {
    const results = await Promise.allSettled([
      authService.provisionOwner(INITIAL_PASSWORD),
      authService.provisionOwner(INITIAL_PASSWORD),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(OwnerAlreadyProvisionedError);

    const owners = await database.db.select().from(ownerCredentials);
    expect(owners).toHaveLength(1);
  });

  it('rejects bad passwords without creating a session, and opens /auth/me on valid login', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    const badRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: 'wrong-password-12345' })
      .expect(401);
    expect(badRes.headers['set-cookie']).toBeUndefined();
    expect(await database.db.select().from(sessions)).toHaveLength(0);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('User-Agent', 'Laptop-Browser')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);

    const rawSetCookie = loginRes.headers['set-cookie'] as
      string[] | string | undefined;
    expect(rawSetCookie).toBeDefined();
    const cookieHeaderString = Array.isArray(rawSetCookie)
      ? rawSetCookie[0]
      : String(rawSetCookie);
    expect(cookieHeaderString).toContain('HttpOnly');
    expect(cookieHeaderString).toContain('SameSite=Lax');

    const cookie = extractCookie(rawSetCookie);

    const meRes = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(200);
    expect(meRes.body).toMatchObject({
      authenticated: true,
      session: {
        deviceLabel: 'Laptop-Browser',
      },
    });

    await request(app.getHttpServer())
      .get('/')
      .set('Cookie', cookie)
      .expect(200);
  });

  it('isolates two device sessions on logout and revokes all sessions on password reset', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    const laptopRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('User-Agent', 'Laptop')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);
    const laptopCookie = extractCookie(laptopRes.headers['set-cookie']);

    const phoneRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('User-Agent', 'Phone')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);
    const phoneCookie = extractCookie(phoneRes.headers['set-cookie']);

    const laptopMe = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', laptopCookie)
      .expect(200);
    const phoneMe = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', phoneCookie)
      .expect(200);

    const laptopBody = laptopMe.body as AuthSessionBody;
    const phoneBody = phoneMe.body as AuthSessionBody;
    expect(laptopBody.session.id).not.toBe(phoneBody.session.id);

    // Logout laptop only
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', laptopCookie)
      .expect(200);

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', laptopCookie)
      .expect(401);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', phoneCookie)
      .expect(200);

    // Reset owner password atomically revokes phone session too
    const resetResult = await authService.resetOwnerPassword(RESET_PASSWORD);
    expect(resetResult.revokedSessionCount).toBe(1);

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', phoneCookie)
      .expect(401);

    // Old password rejected, new password accepted
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: INITIAL_PASSWORD })
      .expect(401);

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: RESET_PASSWORD })
      .expect(200);
  });

  it('rejects disallowed cross-origin mutations with 403', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    await request(app.getHttpServer())
      .post('/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ password: INITIAL_PASSWORD })
      .expect(403);
  });

  it('rejects expired sessions with 401', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);
    const cookie = extractCookie(loginRes.headers['set-cookie']);
    const loginBody = loginRes.body as AuthSessionBody;
    const sessionId = loginBody.session.id;

    await database.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.id, sessionId));

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(401);
  });

  it('persists an active session across an application restart', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);
    const cookie = extractCookie(loginRes.headers['set-cookie']);

    await app.close();
    app = await createTestApp();

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(200);
  });

  it('throttles excessive login attempts with 429', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);
    const limit = app.get(AppConfigService).loginThrottleLimit;

    for (let i = 0; i < limit; i++) {
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ password: 'wrong-password-12345' })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: 'wrong-password-12345' })
      .expect(429);
  });

  it('sets Cache-Control: no-store on authenticated responses and auth endpoints', async () => {
    await authService.provisionOwner(INITIAL_PASSWORD);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: INITIAL_PASSWORD })
      .expect(200);
    expect(loginRes.headers['cache-control']).toBe('no-store');
    const cookie = extractCookie(loginRes.headers['set-cookie']);

    const meRes = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(200);
    expect(meRes.headers['cache-control']).toBe('no-store');

    const rootRes = await request(app.getHttpServer())
      .get('/')
      .set('Cookie', cookie)
      .expect(200);
    expect(rootRes.headers['cache-control']).toBe('no-store');

    const logoutRes = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', cookie)
      .expect(200);
    expect(logoutRes.headers['cache-control']).toBe('no-store');
  });

  it('prevents an old-credential login from leaving an active session after password reset', async () => {
    const owner = await authService.provisionOwner(INITIAL_PASSWORD);
    const authRepo = app.get(AuthRepository);

    // Reset completes before session issuance finishes
    await authService.resetOwnerPassword(RESET_PASSWORD);
    const staleSession = await authRepo.createSessionIfCredentialUnchanged({
      expectedPasswordHash: owner.passwordHash,
      expectedUpdatedAt: owner.updatedAt,
      tokenDigest: 'stale-digest',
      deviceLabel: 'Stale-Device',
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(staleSession).toBeNull();

    // Concurrent login(old) vs resetOwnerPassword(new) cannot leave an active session
    await Promise.allSettled([
      authService.login(INITIAL_PASSWORD, 'Concurrent-Device'),
      authService.resetOwnerPassword('dockstation-test-password-3'),
    ]);

    const activeSessions = await database.db.select().from(sessions);
    const usable = activeSessions.filter((s) => s.revokedAt === null);
    expect(usable).toHaveLength(0);
  });

  it('refuses to clean or reseed a non-test database', () => {
    expect(() => assertTestDatabase('dockstation')).toThrow(
      /Refusing to clean or reseed non-test database/,
    );
  });
});
