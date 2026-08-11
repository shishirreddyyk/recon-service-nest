import { Body, Controller, HttpCode, Post } from '@nestjs/common';

import { ReconcileRequestDto } from './recon.dto';
import { ReconService } from './recon.service';

@Controller('recon')
export class ReconController {
  constructor(private readonly recon: ReconService) {}

  /**
   * POST because it takes a body, 200 not 201 because nothing is created -
   * reconciliation is a pure function of its inputs, and a client that reruns
   * the same batch gets the same answer without a duplicate resource.
   */
  @Post('run')
  @HttpCode(200)
  run(@Body() body: ReconcileRequestDto) {
    return this.recon.run(body.left, body.right);
  }
}
