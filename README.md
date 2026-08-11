# recon-service-nest

A reconciliation and exception-resolution API in **NestJS + TypeScript**: match a
fund administrator's view of a day's activity against the custodian's, and
produce an explainable break for everything that does not correspond.

**39 tests including real HTTP round trips. Typecheck clean.**

## The problem

Two systems hold the same transactions and routinely disagree — a trade booked a
day apart, a fee applied on one side only, a rounding difference on an FX leg.
Matching what genuinely corresponds is the easy half. The hard half is that every
remaining difference has to be a break somebody can act on.

## Two decisions run through everything

**Money is integer minor units. Never a float.** `0.1 + 0.2 !== 0.3`, and an
engine that reports a one-cent break caused by its own arithmetic destroys trust
in every break it reports. The DTO rejects a fractional amount at the edge rather
than truncating it three layers down, and the config loader rejects a fractional
*tolerance* for the same reason.

**Every match carries the reason it matched.** Operations staff read these, and
eventually so do auditors. "Matched" with no basis is not reviewable, and a
matching engine nobody can audit does not get deployed into a fund
administrator. Each match records its basis — `exact`, `reference`, `tolerance`,
`date_shift` — the signed difference, the date offset, and a sentence explaining
it.

## Matching runs strongest-basis-first

Passes go exact → shared reference → tolerance/date-shift, and each consumes its
counterpart. Running the weaker passes first lets a near-match steal a row that
had a perfect one waiting, producing **two** spurious breaks instead of zero.
There is a test for exactly that: a near-match and an exact match competing for
the same left row, asserting the exact one wins.

A shared reference outranks a coincidental amount match, because a reference is a
deliberate identifier. But a reference match **never** nets across currencies —
that raises a `currency_mismatch` exception instead.

## Tolerances are YAML, not code

An operations lead changing a JPY tolerance should be a reviewed config edit, not
a pull request against the engine. It is also the artifact an auditor asks for
when they want to know what the system was permitted to net at a point in time.

The default is **zero tolerance**: a break is the safe outcome, silently
absorbing differences is not. The file is validated at startup and fails loudly,
rather than halfway through a run where an operator has to work out why half the
day matched under different rules.

The JPY entry carries a comment worth reading — JPY has no minor unit, so a
tolerance of `1` is a whole yen, a hundred times looser than a one-cent USD
tolerance. That is the kind of value that gets copied across currencies without
anyone noticing.

## Breaks say which side they came from

`unmatched_left` and `unmatched_right` are distinct reasons, so an exception
routes to the team that owns that side. The summary sums **absolute**
differences: netting +5 against −5 to report zero hides two real breaks.

## API

`POST /recon/run` → 200. POST because it takes a body, 200 rather than 201
because nothing is created — reconciliation is a pure function of its inputs, so
rerunning a batch is safe.

Validation rejects float amounts, malformed dates, invalid ISO 4217 codes, and
**unrecognised fields** — an unexpected key in a financial payload usually means
the caller is sending a shape nobody agreed to.

## Running it

```bash
npm install
npm run typecheck
npm test
npm run build && npm start
```

## Scope

Storage is out of scope: the engine is pure and the endpoint is stateless, which
is what makes it testable without a database. A real deployment persists runs and
break dispositions, and streams a day's file rather than accepting a bounded
batch.
