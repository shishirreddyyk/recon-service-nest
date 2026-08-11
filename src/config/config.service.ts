import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

import { DEFAULT_CONFIG, type ReconConfig, type ToleranceRule } from '../recon/recon.engine';

/**
 * Loads tolerance rules from YAML.
 *
 * Validated on load rather than on first use. A malformed tolerance file should
 * fail at startup, loudly, not halfway through a reconciliation run where the
 * operator has to work out why half the day matched under different rules.
 */
@Injectable()
export class ReconConfigService {
  private readonly logger = new Logger(ReconConfigService.name);
  private config: ReconConfig = DEFAULT_CONFIG;

  loadFromFile(path: string): ReconConfig {
    const raw = readFileSync(path, 'utf8');
    return this.loadFromString(raw);
  }

  loadFromString(raw: string): ReconConfig {
    const parsed: unknown = parse(raw);
    this.config = this.validate(parsed);
    this.logger.log(
      `loaded tolerances for: ${Object.keys(this.config.tolerances).join(', ')}`,
    );
    return this.config;
  }

  get(): ReconConfig {
    return this.config;
  }

  private validate(parsed: unknown): ReconConfig {
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('tolerance config must be a mapping');
    }
    const root = parsed as Record<string, unknown>;
    const rawTolerances = root['tolerances'];

    if (typeof rawTolerances !== 'object' || rawTolerances === null) {
      throw new Error('tolerance config requires a "tolerances" mapping');
    }

    const tolerances: Record<string, ToleranceRule> = {};
    for (const [currency, value] of Object.entries(rawTolerances as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) {
        throw new Error(`tolerance for ${currency} must be a mapping`);
      }
      const rule = value as Record<string, unknown>;
      const amountMinor = rule['amountMinor'];
      const dateShiftDays = rule['dateShiftDays'];

      if (!Number.isInteger(amountMinor) || (amountMinor as number) < 0) {
        // Not a float. A fractional tolerance on integer minor units is a
        // category error and would silently truncate.
        throw new Error(`${currency}: amountMinor must be a non-negative integer`);
      }
      if (!Number.isInteger(dateShiftDays) || (dateShiftDays as number) < 0) {
        throw new Error(`${currency}: dateShiftDays must be a non-negative integer`);
      }
      tolerances[currency] = {
        amountMinor: amountMinor as number,
        dateShiftDays: dateShiftDays as number,
      };
    }

    if (!tolerances['default']) {
      throw new Error('tolerance config must define a "default" rule');
    }

    return {
      tolerances,
      useReferenceMatching: root['useReferenceMatching'] !== false,
    };
  }
}
