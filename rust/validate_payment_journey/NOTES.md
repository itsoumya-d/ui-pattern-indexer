# Notes: validate_payment_journey

This crate validates one UI payment journey against indexed platform patterns and Singapore PDPA transfer and breach-reporting rules, returning a normalized minor-unit posting or a typed error.

## Design decisions

1. Typed `PaymentValidationError` enum instead of generic error strings: callers can match each failure mode (empty input, identical accounts, invalid amount, invalid currency, missing pattern, PDPA transfer violation, breach window violation) directly without parsing messages.
2. Standard-library-only crate with `#![forbid(unsafe_code)]` and `i64` minor units: avoids floating-point rounding drift in payment amounts and keeps the validation core free of runtime dependencies or unsafe blocks.
3. Mirror the JavaScript `limit: 100` search bound and exact trimming/uppercasing semantics: keeps parity exact with `validatePaymentJourney` across Unicode identifiers, fallback IDs, and boundary values like `72` reporting hours.

## Interviewer questions

1. Q: Why store `amount_minor` as `i64` instead of `f64`?
   A: Binary floating point introduces representation drift on decimal currency values. Integer minor units preserve exact equality and prevent rounding discrepancies before ledger settlement.
2. Q: How do you handle `pattern_id` lookup parity with `indexer.search({ platform, limit: 100 })`?
   A: The function checks the first 100 supplied pattern entries for an exact `(platform, id)` match and returns `MissingPattern` if absent. That keeps behavior identical to the original adapter.
3. Q: What happens when `reporting_hours` equals `incident_reporting_window_hours`?
   A: The check uses strict greater-than (`>`), so a value equal to `72` hours passes while anything above `72` hours returns `PdpaBreachWindowViolation`.
