import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { RejectNulPipe } from './common/reject-nul.pipe.js';
import { assertConfig, config } from './config.js';

/** Shared by main.ts and the e2e tests so both run the same pipeline. */
export function configureApp(app: NestExpressApplication) {
  assertConfig();
  // The API serves JSON; the only HTML is Swagger UI, which the default
  // content security policy would break, so that one header is left off.
  app.use(helmet({ contentSecurityPolicy: false }));
  app.set('trust proxy', config.trustProxy);
  app.useBodyParser('json', { limit: '1mb' });
  app.useGlobalPipes(
    new RejectNulPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
}
