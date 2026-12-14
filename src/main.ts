import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { config } from './config.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule);
configureApp(app);

const openapi = new DocumentBuilder()
  .setTitle('Team Notes API')
  .setDescription('Note-taking service shared amongst small teams')
  .setVersion('1.0')
  .addBearerAuth()
  .build();
SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, openapi));

await app.listen(config.port, '0.0.0.0');
