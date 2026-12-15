import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

// The main suite raises the limits out of the way; here the app is booted with
// small ones. Config is read while the app is created, so set it before boot().
async function boot(
  env: Record<string, string>,
): Promise<NestExpressApplication> {
  Object.assign(process.env, env);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  return app;
}

const badLogin = (app: NestExpressApplication, forwardedFor?: string) => {
  const req = request(app.getHttpServer()).post('/auth/login');
  if (forwardedFor) req.set('X-Forwarded-For', forwardedFor);
  return req.send({ email: 'nobody@example.com', password: 'wrong-password' });
};

describe('rate limiting', () => {
  it('limits sign-in attempts per client, and a forged X-Forwarded-For does not reset it', async () => {
    const app = await boot({
      AUTH_RATE_LIMIT_PER_MINUTE: '3',
      RATE_LIMIT_PER_MINUTE: '100',
      TRUST_PROXY: '0',
    });
    try {
      for (let i = 0; i < 3; i++)
        expect((await badLogin(app)).status).toBe(401);
      expect((await badLogin(app)).status).toBe(429);
      expect((await badLogin(app, '203.0.113.7')).status).toBe(429);
      // The health probe is never throttled.
      await request(app.getHttpServer()).get('/health').expect(200);
    } finally {
      await app.close();
    }
  });

  it('counts per forwarded client when one proxy is trusted', async () => {
    const app = await boot({
      AUTH_RATE_LIMIT_PER_MINUTE: '3',
      RATE_LIMIT_PER_MINUTE: '100',
      TRUST_PROXY: '1',
    });
    try {
      for (let i = 0; i < 3; i++) {
        expect((await badLogin(app, '203.0.113.7')).status).toBe(401);
      }
      expect((await badLogin(app, '203.0.113.7')).status).toBe(429);
      expect((await badLogin(app, '203.0.113.8')).status).toBe(401); // another client
      // Only the hop the proxy appended is believed, not what the client sent.
      expect((await badLogin(app, '198.51.100.1, 203.0.113.7')).status).toBe(
        429,
      );
    } finally {
      await app.close();
    }
  });

  it('limits signed-in traffic per user, not per shared IP', async () => {
    const app = await boot({
      AUTH_RATE_LIMIT_PER_MINUTE: '100',
      RATE_LIMIT_PER_MINUTE: '5',
      TRUST_PROXY: '0',
    });
    const http = request(app.getHttpServer());
    const signUp = async (name: string) => {
      const res = await http
        .post('/auth/register')
        .send({
          email: `${name}-${Date.now()}@example.com`,
          name,
          password: 'correct-horse',
        })
        .expect(201);
      return { Authorization: `Bearer ${res.body.accessToken}` };
    };
    try {
      const alice = await signUp('rl-alice');
      const bob = await signUp('rl-bob');
      for (let i = 0; i < 5; i++)
        await http.get('/teams').set(alice).expect(200);
      await http.get('/teams').set(alice).expect(429);
      // Same IP, different user: unaffected by Alice's usage.
      await http.get('/teams').set(bob).expect(200);
    } finally {
      await app.close();
    }
  });
});
