// Runs the original `validatePaymentJourney` of this repo and writes fixtures/validate_payment_journey.json.
// The Rust core in rust/validate_payment_journey must give the same answer for every case.
import { mkdirSync, writeFileSync } from "node:fs";
import * as original from "../integrations/gcp-workspace-identity-governor/adapter.mjs";

const validatePaymentJourney = original.validatePaymentJourney ?? original.default?.validatePaymentJourney;

const BASE_RULES = [
  {
    id: "SG-PDPA-2012-TRANSFER-LIMITATION",
    values: { require_comparable_safeguards_or_consent: true },
    source_url: "https://sso.agc.gov.sg/Act/PDPA2012",
  },
  {
    id: "SG-PDPA-2012-BREACH-3DAYS",
    values: { incident_reporting_window_hours: 72 },
    source_url: "https://www.pdpc.gov.sg/",
  },
];

const BASE_PATTERNS = [
  { id: "pat-checkout-ios", platform: "ios" },
  { id: "pat-transfer-android", platform: "android" },
  { id: "pat-payout-web", platform: "web" },
];

// Each case: ["short_name", [first argument, second argument, ...]].
const CASES = [
  // 6 normal cases
  [
    "normal_ios_sgd_payment",
    [
      BASE_PATTERNS,
      {
        id: "j-101",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-101",
        debitAccount: "acct-buyer",
        creditAccount: "acct-merchant",
        amountMinor: 15000,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "normal_android_usd_fallback_id",
    [
      BASE_PATTERNS,
      {
        patternId: "pat-transfer-android",
        platform: "android",
        idempotencyKey: "idem-202",
        debitAccount: "acct-wallet-a",
        creditAccount: "acct-wallet-b",
        amountMinor: 4250,
        currency: "USD",
      },
      BASE_RULES,
    ],
  ],
  [
    "normal_whitespace_and_lowercase_currency",
    [
      BASE_PATTERNS,
      {
        id: "j-303",
        patternId: "pat-payout-web",
        platform: "web",
        idempotencyKey: "  idem-303  ",
        debitAccount: "  acct-ops ",
        creditAccount: " acct-vendor  ",
        amountMinor: 999,
        currency: "  sgd ",
      },
      BASE_RULES,
    ],
  ],
  [
    "normal_cross_border_with_safeguards",
    [
      BASE_PATTERNS,
      {
        id: "j-404",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-404",
        debitAccount: "acct-sg",
        creditAccount: "acct-eu",
        amountMinor: 120000,
        currency: "EUR",
        crossBorderTransfer: true,
        comparableSafeguards: true,
      },
      BASE_RULES,
    ],
  ],
  [
    "normal_reporting_hours_at_exact_limit",
    [
      BASE_PATTERNS,
      {
        id: "j-505",
        patternId: "pat-payout-web",
        platform: "web",
        idempotencyKey: "idem-505",
        debitAccount: "acct-clearing",
        creditAccount: "acct-partner",
        amountMinor: 8500,
        currency: "NZD",
        reportingHours: 72,
      },
      BASE_RULES,
    ],
  ],
  [
    "normal_unicode_account_and_id",
    [
      BASE_PATTERNS,
      {
        id: "j-café",
        patternId: "pat-transfer-android",
        platform: "android",
        idempotencyKey: "idem-東京",
        debitAccount: "ops-sg-café",
        creditAccount: "treasury-東京",
        amountMinor: 50000,
        currency: "jpy",
      },
      BASE_RULES,
    ],
  ],
  // 6 hard cases
  [
    "empty_missing_idempotency_key",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-1",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "   ",
        debitAccount: "acct-a",
        creditAccount: "acct-b",
        amountMinor: 100,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "invalid_same_debit_and_credit",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-2",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-bad-2",
        debitAccount: "acct-same",
        creditAccount: "acct-same",
        amountMinor: 100,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "negative_amount_minor",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-3",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-bad-3",
        debitAccount: "acct-a",
        creditAccount: "acct-b",
        amountMinor: -500,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "zero_amount_minor",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-4",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-bad-4",
        debitAccount: "acct-a",
        creditAccount: "acct-b",
        amountMinor: 0,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "invalid_missing_pattern_for_platform",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-5",
        patternId: "pat-transfer-android",
        platform: "ios",
        idempotencyKey: "idem-bad-5",
        debitAccount: "acct-a",
        creditAccount: "acct-b",
        amountMinor: 250,
        currency: "SGD",
      },
      BASE_RULES,
    ],
  ],
  [
    "invalid_cross_border_without_safeguards",
    [
      BASE_PATTERNS,
      {
        id: "j-bad-6",
        patternId: "pat-checkout-ios",
        platform: "ios",
        idempotencyKey: "idem-bad-6",
        debitAccount: "acct-sg",
        creditAccount: "acct-us",
        amountMinor: 1000,
        currency: "USD",
        crossBorderTransfer: true,
        comparableSafeguards: false,
      },
      BASE_RULES,
    ],
  ],
];

// Calls the original function with the arguments of one case.
function call(args) {
  const [patterns, journey, rulesList] = args;
  const indexer = {
    search: ({ platform }) => ({
      items: patterns.filter((item) => item.platform === platform),
    }),
  };
  const rulesById = new Map(rulesList.map((rule) => [rule.id, rule]));
  return validatePaymentJourney(indexer, journey, rulesById);
}

const cases = CASES.map(([name, args]) => {
  const given = JSON.parse(JSON.stringify(args));
  try {
    return { name, args: given, expected: call(args) ?? null };
  } catch (error) {
    return { name, args: given, error: error.name };
  }
});
const data = { unit: "validate_payment_journey", source: "integrations/gcp-workspace-identity-governor/adapter.mjs:validatePaymentJourney", cases };
mkdirSync(new URL("../fixtures/", import.meta.url), { recursive: true });
writeFileSync(new URL("../fixtures/validate_payment_journey.json", import.meta.url), JSON.stringify(data, null, 2) + "\n");
process.stdout.write(`${cases.length} cases written to fixtures/validate_payment_journey.json\n`);
