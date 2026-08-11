/**
 * Reconciliation between two records of the same transactions.
 *
 * A fund administrator holds one view of a day's activity and the custodian
 * holds another. They should agree and routinely do not: a trade booked a day
 * apart, a fee applied on one side only, a rounding difference on an FX leg.
 * The job is to match what genuinely corresponds and produce an *explainable*
 * exception for everything else.
 *
 * Two decisions run through the whole file.
 *
 * **Money is integer minor units.** Never a float. `0.1 + 0.2 !== 0.3`, and a
 * reconciliation engine that reports a one-cent break caused by its own
 * arithmetic destroys trust in every break it reports.
 *
 * **Every match carries the reason it matched.** These outputs are read by
 * operations staff and, eventually, auditors. "Matched" with no basis is not
 * reviewable, and a matching engine nobody can audit does not get deployed into
 * a fund administrator.
 */

export interface Transaction {
  /** Source-assigned identifier. Unique within a source, not across them. */
  id: string;
  /** ISO date, YYYY-MM-DD. */
  tradeDate: string;
  account: string;
  /** ISO 4217. */
  currency: string;
  /** Signed minor units: cents for USD. Never a float. */
  amountMinor: number;
  reference?: string;
}

export type MatchBasis = 'exact' | 'reference' | 'tolerance' | 'date_shift';

export interface Match {
  left: Transaction;
  right: Transaction;
  basis: MatchBasis;
  /** Signed difference, left minus right, in minor units. */
  differenceMinor: number;
  /** Whole days the right leg is offset from the left. */
  dateOffsetDays: number;
  explanation: string;
}

export type ExceptionReason =
  | 'unmatched_left'
  | 'unmatched_right'
  | 'amount_outside_tolerance'
  | 'currency_mismatch';

export interface ReconException {
  reason: ExceptionReason;
  transaction: Transaction;
  candidate?: Transaction;
  explanation: string;
}

export interface ReconResult {
  matches: Match[];
  exceptions: ReconException[];
  summary: {
    leftCount: number;
    rightCount: number;
    matchedCount: number;
    exceptionCount: number;
    /** Sum of |difference| across matches, in minor units. */
    netDifferenceMinor: number;
  };
}

export interface ToleranceRule {
  /** Absolute tolerance in minor units. */
  amountMinor: number;
  /** How many days either side a match may be shifted. */
  dateShiftDays: number;
}

export interface ReconConfig {
  /** Per-currency tolerance, with a `default` key as the fallback. */
  tolerances: Record<string, ToleranceRule>;
  /** Match on a shared reference even when amounts differ within tolerance. */
  useReferenceMatching: boolean;
}

export const DEFAULT_CONFIG: ReconConfig = {
  tolerances: { default: { amountMinor: 0, dateShiftDays: 0 } },
  useReferenceMatching: true,
};

function toleranceFor(config: ReconConfig, currency: string): ToleranceRule {
  return (
    config.tolerances[currency] ??
    config.tolerances['default'] ?? { amountMinor: 0, dateShiftDays: 0 }
  );
}

function daysBetween(a: string, b: string): number {
  const left = Date.parse(`${a}T00:00:00Z`);
  const right = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(left) || Number.isNaN(right)) {
    throw new Error(`invalid date in reconciliation input: ${a} / ${b}`);
  }
  return Math.round((right - left) / 86_400_000);
}

/**
 * Reconciles two sides.
 *
 * Greedy in passes, strongest basis first: an exact match is consumed before a
 * tolerance match can claim the same row. Running the weaker passes first would
 * let a near-match steal a counterpart that had a perfect one waiting, which
 * produces two spurious breaks instead of zero.
 */
export function reconcile(
  left: Transaction[],
  right: Transaction[],
  config: ReconConfig = DEFAULT_CONFIG,
): ReconResult {
  const matches: Match[] = [];
  const exceptions: ReconException[] = [];

  const availableRight = new Map(right.map((t, i) => [i, t]));
  const consumedLeft = new Set<number>();

  const claim = (
    leftIndex: number,
    rightIndex: number,
    basis: MatchBasis,
    explanation: string,
  ): void => {
    const l = left[leftIndex]!;
    const r = availableRight.get(rightIndex)!;
    matches.push({
      left: l,
      right: r,
      basis,
      differenceMinor: l.amountMinor - r.amountMinor,
      dateOffsetDays: daysBetween(l.tradeDate, r.tradeDate),
      explanation,
    });
    consumedLeft.add(leftIndex);
    availableRight.delete(rightIndex);
  };

  // Pass 1: exact. Same account, currency, date and amount.
  left.forEach((l, i) => {
    if (consumedLeft.has(i)) return;
    for (const [j, r] of availableRight) {
      if (
        l.account === r.account &&
        l.currency === r.currency &&
        l.tradeDate === r.tradeDate &&
        l.amountMinor === r.amountMinor
      ) {
        claim(i, j, 'exact', 'account, currency, date and amount all agree');
        return;
      }
    }
  });

  // Pass 2: shared reference. A reference is a deliberate identifier, so it
  // outranks a coincidental amount match.
  if (config.useReferenceMatching) {
    left.forEach((l, i) => {
      if (consumedLeft.has(i) || !l.reference) return;
      for (const [j, r] of availableRight) {
        if (r.reference && r.reference === l.reference && l.account === r.account) {
          if (l.currency !== r.currency) {
            exceptions.push({
              reason: 'currency_mismatch',
              transaction: l,
              candidate: r,
              explanation:
                `reference ${l.reference} matches but currency differs ` +
                `(${l.currency} vs ${r.currency}); never netted across currencies`,
            });
            consumedLeft.add(i);
            availableRight.delete(j);
            return;
          }
          const diff = l.amountMinor - r.amountMinor;
          const tolerance = toleranceFor(config, l.currency);
          if (Math.abs(diff) <= tolerance.amountMinor) {
            claim(i, j, 'reference', `shared reference ${l.reference}, difference ${diff} minor units within tolerance`);
          } else {
            exceptions.push({
              reason: 'amount_outside_tolerance',
              transaction: l,
              candidate: r,
              explanation:
                `reference ${l.reference} matches but amounts differ by ${diff} minor units, ` +
                `tolerance is ${tolerance.amountMinor}`,
            });
            consumedLeft.add(i);
            availableRight.delete(j);
          }
          return;
        }
      }
    });
  }

  // Pass 3: tolerance, optionally with a date shift.
  left.forEach((l, i) => {
    if (consumedLeft.has(i)) return;
    const tolerance = toleranceFor(config, l.currency);

    for (const [j, r] of availableRight) {
      if (l.account !== r.account || l.currency !== r.currency) continue;

      const offset = daysBetween(l.tradeDate, r.tradeDate);
      if (Math.abs(offset) > tolerance.dateShiftDays) continue;

      const diff = l.amountMinor - r.amountMinor;
      if (Math.abs(diff) > tolerance.amountMinor) continue;

      const basis: MatchBasis = offset === 0 ? 'tolerance' : 'date_shift';
      claim(
        i,
        j,
        basis,
        offset === 0
          ? `amount differs by ${diff} minor units, within tolerance ${tolerance.amountMinor}`
          : `booked ${Math.abs(offset)} day(s) apart, difference ${diff} minor units within tolerance`,
      );
      return;
    }
  });

  // Whatever is left on each side is a break, and says which side it came from
  // so it can be routed to the team that owns it.
  left.forEach((l, i) => {
    if (consumedLeft.has(i)) return;
    exceptions.push({
      reason: 'unmatched_left',
      transaction: l,
      explanation: 'no counterpart on the right within the configured tolerance',
    });
  });
  for (const r of availableRight.values()) {
    exceptions.push({
      reason: 'unmatched_right',
      transaction: r,
      explanation: 'no counterpart on the left within the configured tolerance',
    });
  }

  return {
    matches,
    exceptions,
    summary: {
      leftCount: left.length,
      rightCount: right.length,
      matchedCount: matches.length,
      exceptionCount: exceptions.length,
      netDifferenceMinor: matches.reduce((sum, m) => sum + Math.abs(m.differenceMinor), 0),
    },
  };
}
