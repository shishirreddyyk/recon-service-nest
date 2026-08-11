import { Injectable } from '@nestjs/common';

import { ReconConfigService } from '../config/config.service';
import { reconcile, type ReconResult, type Transaction } from './recon.engine';

@Injectable()
export class ReconService {
  constructor(private readonly config: ReconConfigService) {}

  run(left: Transaction[], right: Transaction[]): ReconResult {
    return reconcile(left, right, this.config.get());
  }
}
