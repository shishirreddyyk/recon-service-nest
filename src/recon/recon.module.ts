import { Module } from '@nestjs/common';

import { ReconConfigService } from '../config/config.service';
import { ReconController } from './recon.controller';
import { ReconService } from './recon.service';

@Module({
  controllers: [ReconController],
  providers: [ReconService, ReconConfigService],
  exports: [ReconService],
})
export class ReconModule {}
