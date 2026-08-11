import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { join } from 'node:path';

import 'reflect-metadata';

import { AppModule } from './app.module';
import { ReconConfigService } from './config/config.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(
    new ValidationPipe({
      // Strip unknown fields and reject them: an unexpected key in a financial
      // payload usually means the caller is sending a shape nobody agreed to.
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Fail at startup if the tolerance file is malformed, not mid-run.
  app.get(ReconConfigService).loadFromFile(join(process.cwd(), 'config', 'tolerances.yaml'));

  await app.listen(3000);
}

void bootstrap();
