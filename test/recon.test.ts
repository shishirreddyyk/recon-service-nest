import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import 'reflect-metadata';

import { AppModule } from '../src/app.module';
import { ReconConfigService } from '../src/config/config.service';
import {
  DEFAULT_CONFIG,
  reconcile,
  type ReconConfig,
  type Transaction,
} from '../src/recon/recon.engine';

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'T1',
  tradeDate: '2026-08-03',
  account: 'ACC-1',
  currency: 'USD',
  amountMinor: 100_00,
  ...over,
});

const withTolerance = (amountMinor: number, dateShiftDays = 0): ReconConfig => ({
  tolerances: { default: { amountMinor, dateShiftDays } },
  useReferenceMatching: true,
});

// ------------------------------------------------------------ exact matching

describe('exact matching', () => {
  it('matches identical rows', () => {
    const result = reconcile([tx()], [tx({ id: 'C1' })]);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.basis).toBe('exact');
    expect(result.exceptions).toHaveLength(0);
  });

  it('records why it matched', () => {
    // "Matched" with no basis is not reviewable, and an engine nobody can audit
    // does not get deployed into a fund administrator.
    const result = reconcile([tx()], [tx({ id: 'C1' })]);
    expect(result.matches[0]!.explanation).toMatch(/account, currency, date and amount/);
  });

  it('does not match across accounts', () => {
    const result = reconcile([tx()], [tx({ account: 'ACC-2' })]);
    expect(result.matches).toHaveLength(0);
    expect(result.exceptions.map((e) => e.reason)).toEqual(['unmatched_left', 'unmatched_right']);
  });

  it('does not match across currencies', () => {
    const result = reconcile([tx()], [tx({ currency: 'EUR' })]);
    expect(result.matches).toHaveLength(0);
  });

  it('consumes a counterpart so it cannot match twice', () => {
    const result = reconcile([tx({ id: 'A' }), tx({ id: 'B' })], [tx({ id: 'C' })]);
    expect(result.matches).toHaveLength(1);
    expect(result.exceptions.filter((e) => e.reason === 'unmatched_left')).toHaveLength(1);
  });

  it('an exact match is claimed before a tolerance match can steal it', () => {
    // Running the weaker pass first lets a near-match take a counterpart that
    // had a perfect one waiting - two spurious breaks instead of zero.
    const left = [tx({ id: 'L1', amountMinor: 100_00 })];
    const right = [
      tx({ id: 'R_near', amountMinor: 100_01 }),
      tx({ id: 'R_exact', amountMinor: 100_00 }),
    ];
    const result = reconcile(left, right, withTolerance(5));

    expect(result.matches[0]!.right.id).toBe('R_exact');
    expect(result.matches[0]!.basis).toBe('exact');
  });
});

// -------------------------------------------------------------- tolerances

describe('tolerances', () => {
  it('does not net a difference by default', () => {
    // A break is the safe default; silently absorbing differences is not.
    const result = reconcile([tx({ amountMinor: 100_00 })], [tx({ amountMinor: 100_01 })]);
    expect(result.matches).toHaveLength(0);
  });

  it('matches within tolerance and reports the difference', () => {
    const result = reconcile(
      [tx({ amountMinor: 100_00 })],
      [tx({ amountMinor: 100_01 })],
      withTolerance(1),
    );
    expect(result.matches[0]!.basis).toBe('tolerance');
    expect(result.matches[0]!.differenceMinor).toBe(-1);
  });

  it('rejects a difference one unit outside tolerance', () => {
    const result = reconcile(
      [tx({ amountMinor: 100_00 })],
      [tx({ amountMinor: 100_02 })],
      withTolerance(1),
    );
    expect(result.matches).toHaveLength(0);
  });

  it('applies tolerance symmetrically', () => {
    const under = reconcile([tx({ amountMinor: 99_99 })], [tx({ amountMinor: 100_00 })], withTolerance(1));
    const over = reconcile([tx({ amountMinor: 100_01 })], [tx({ amountMinor: 100_00 })], withTolerance(1));
    expect(under.matches).toHaveLength(1);
    expect(over.matches).toHaveLength(1);
  });

  it('uses a per-currency rule over the default', () => {
    const config: ReconConfig = {
      tolerances: { default: { amountMinor: 0, dateShiftDays: 0 }, USD: { amountMinor: 5, dateShiftDays: 0 } },
      useReferenceMatching: true,
    };
    const usd = reconcile([tx({ amountMinor: 100_00 })], [tx({ amountMinor: 100_03 })], config);
    const jpy = reconcile(
      [tx({ currency: 'JPY', amountMinor: 10_000 })],
      [tx({ currency: 'JPY', amountMinor: 10_003 })],
      config,
    );
    expect(usd.matches).toHaveLength(1);
    expect(jpy.matches).toHaveLength(0);
  });

  it('sums absolute differences so offsetting breaks do not cancel', () => {
    // Netting +5 against -5 to report zero hides two real differences.
    const result = reconcile(
      [tx({ id: 'L1', account: 'A', amountMinor: 100_05 }), tx({ id: 'L2', account: 'B', amountMinor: 99_95 })],
      [tx({ id: 'R1', account: 'A', amountMinor: 100_00 }), tx({ id: 'R2', account: 'B', amountMinor: 100_00 })],
      withTolerance(10),
    );
    expect(result.summary.netDifferenceMinor).toBe(10);
  });
});

// ------------------------------------------------------------- date shifts

describe('date shifts', () => {
  it('matches a trade booked a day apart when allowed', () => {
    const result = reconcile(
      [tx({ tradeDate: '2026-08-03' })],
      [tx({ tradeDate: '2026-08-04' })],
      withTolerance(0, 1),
    );
    expect(result.matches[0]!.basis).toBe('date_shift');
    expect(result.matches[0]!.dateOffsetDays).toBe(1);
  });

  it('refuses a shift beyond the window', () => {
    const result = reconcile(
      [tx({ tradeDate: '2026-08-03' })],
      [tx({ tradeDate: '2026-08-06' })],
      withTolerance(0, 1),
    );
    expect(result.matches).toHaveLength(0);
  });

  it('allows a shift in either direction', () => {
    const back = reconcile(
      [tx({ tradeDate: '2026-08-04' })],
      [tx({ tradeDate: '2026-08-03' })],
      withTolerance(0, 1),
    );
    expect(back.matches[0]!.dateOffsetDays).toBe(-1);
  });

  it('spans a month boundary correctly', () => {
    const result = reconcile(
      [tx({ tradeDate: '2026-07-31' })],
      [tx({ tradeDate: '2026-08-01' })],
      withTolerance(0, 1),
    );
    expect(result.matches[0]!.dateOffsetDays).toBe(1);
  });

  it('rejects an unparseable date rather than guessing', () => {
    expect(() => reconcile([tx({ tradeDate: 'not-a-date' })], [tx()], withTolerance(0, 1)))
      .toThrow(/invalid date/);
  });
});

// -------------------------------------------------------------- references

describe('reference matching', () => {
  it('matches on a shared reference', () => {
    const result = reconcile(
      [tx({ amountMinor: 100_00, reference: 'FX-991' })],
      [tx({ amountMinor: 100_01, reference: 'FX-991' })],
      { tolerances: { default: { amountMinor: 2, dateShiftDays: 0 } }, useReferenceMatching: true },
    );
    expect(result.matches[0]!.basis).toBe('reference');
  });

  it('raises an exception when the reference agrees but the amount does not', () => {
    const result = reconcile(
      [tx({ amountMinor: 100_00, reference: 'FX-991' })],
      [tx({ amountMinor: 500_00, reference: 'FX-991' })],
      withTolerance(1),
    );
    expect(result.exceptions[0]!.reason).toBe('amount_outside_tolerance');
    expect(result.exceptions[0]!.candidate).toBeDefined();
  });

  it('never nets across currencies even on a shared reference', () => {
    const result = reconcile(
      [tx({ reference: 'FX-991', currency: 'USD' })],
      [tx({ reference: 'FX-991', currency: 'EUR' })],
      withTolerance(1000),
    );
    expect(result.exceptions[0]!.reason).toBe('currency_mismatch');
    expect(result.matches).toHaveLength(0);
  });

  it('can be turned off', () => {
    const result = reconcile(
      [tx({ amountMinor: 100_00, reference: 'FX-991' })],
      [tx({ amountMinor: 100_01, reference: 'FX-991' })],
      { tolerances: { default: { amountMinor: 0, dateShiftDays: 0 } }, useReferenceMatching: false },
    );
    expect(result.matches).toHaveLength(0);
  });
});

// -------------------------------------------------------------- exceptions

describe('exceptions', () => {
  it('says which side a break came from', () => {
    // So it routes to the team that owns that side.
    const result = reconcile([tx({ id: 'L' })], [tx({ id: 'R', account: 'OTHER' })]);
    const reasons = result.exceptions.map((e) => e.reason).sort();
    expect(reasons).toEqual(['unmatched_left', 'unmatched_right']);
  });

  it('carries an explanation on every exception', () => {
    const result = reconcile([tx()], [tx({ account: 'OTHER' })]);
    expect(result.exceptions.every((e) => e.explanation.length > 0)).toBe(true);
  });

  it('handles empty input on both sides', () => {
    const result = reconcile([], []);
    expect(result.summary).toMatchObject({ matchedCount: 0, exceptionCount: 0 });
  });

  it('reports every right row when the left side is empty', () => {
    const result = reconcile([], [tx(), tx({ id: 'T2' })]);
    expect(result.exceptions).toHaveLength(2);
    expect(result.exceptions.every((e) => e.reason === 'unmatched_right')).toBe(true);
  });

  it('summary counts agree with the arrays', () => {
    const result = reconcile([tx({ id: 'A' }), tx({ id: 'B', account: 'X' })], [tx({ id: 'C' })]);
    expect(result.summary.matchedCount).toBe(result.matches.length);
    expect(result.summary.exceptionCount).toBe(result.exceptions.length);
    expect(result.summary.leftCount).toBe(2);
  });
});

// ------------------------------------------------------------ yaml config

describe('tolerance config', () => {
  let service: ReconConfigService;
  beforeEach(() => {
    service = new ReconConfigService();
  });

  it('loads per-currency rules from YAML', () => {
    const config = service.loadFromString(`
useReferenceMatching: true
tolerances:
  default: { amountMinor: 0, dateShiftDays: 0 }
  USD: { amountMinor: 1, dateShiftDays: 1 }
`);
    expect(config.tolerances['USD']).toEqual({ amountMinor: 1, dateShiftDays: 1 });
  });

  it('requires a default rule', () => {
    expect(() => service.loadFromString('tolerances:\n  USD: { amountMinor: 1, dateShiftDays: 0 }'))
      .toThrow(/"default"/);
  });

  it('rejects a fractional tolerance', () => {
    // Amounts are integer minor units; a fractional tolerance is a category
    // error that would silently truncate.
    expect(() =>
      service.loadFromString('tolerances:\n  default: { amountMinor: 0.5, dateShiftDays: 0 }'),
    ).toThrow(/non-negative integer/);
  });

  it('rejects a negative tolerance', () => {
    expect(() =>
      service.loadFromString('tolerances:\n  default: { amountMinor: -1, dateShiftDays: 0 }'),
    ).toThrow(/non-negative integer/);
  });

  it('rejects a config with no tolerances mapping', () => {
    expect(() => service.loadFromString('useReferenceMatching: true')).toThrow(/"tolerances"/);
  });

  it('defaults reference matching on when unspecified', () => {
    const config = service.loadFromString('tolerances:\n  default: { amountMinor: 0, dateShiftDays: 0 }');
    expect(config.useReferenceMatching).toBe(true);
  });

  it('falls back to the safe default before a file is loaded', () => {
    expect(new ReconConfigService().get()).toEqual(DEFAULT_CONFIG);
  });
});

// -------------------------------------------------------------------- http

describe('POST /recon/run', () => {
  let app: import('@nestjs/common').INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reconciles a batch and returns 200', async () => {
    const response = await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [tx()], right: [tx({ id: 'C1' })] })
      .expect(200);

    expect(response.body.summary.matchedCount).toBe(1);
  });

  it('rejects a float amount', async () => {
    await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [tx({ amountMinor: 100.5 as number })], right: [] })
      .expect(400);
  });

  it('rejects a malformed date', async () => {
    await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [tx({ tradeDate: '03/08/2026' })], right: [] })
      .expect(400);
  });

  it('rejects an invalid currency code', async () => {
    await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [tx({ currency: 'XYZ' })], right: [] })
      .expect(400);
  });

  it('rejects an unexpected field rather than ignoring it', async () => {
    // An unrecognised key in a financial payload usually means the caller is
    // sending a shape nobody agreed to.
    await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [{ ...tx(), settlementAmount: 999 }], right: [] })
      .expect(400);
  });

  it('accepts empty batches', async () => {
    const response = await request(app.getHttpServer())
      .post('/recon/run')
      .send({ left: [], right: [] })
      .expect(200);
    expect(response.body.summary.leftCount).toBe(0);
  });
});
