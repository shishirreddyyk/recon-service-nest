import { Module } from '@nestjs/common';

import { ReconModule } from './recon/recon.module';

@Module({ imports: [ReconModule] })
export class AppModule {}
