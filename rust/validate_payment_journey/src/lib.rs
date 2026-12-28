//! Validates one UI payment journey against indexed patterns and PDPA limits. The Rust version of `validatePaymentJourney` in `integrations/gcp-workspace-identity-governor/adapter.mjs`.
#![forbid(unsafe_code)]

use std::fmt;

/// An indexed UI pattern matched by ID and platform.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedPattern {
    /// Unique identifier of the indexed pattern.
    pub id: String,
    /// Target platform such as `ios`, `android`, or `web`.
    pub platform: String,
}

/// Country compliance rule governing payment transfers or breach reporting windows.
#[derive(Debug, Clone, PartialEq)]
pub struct GovernanceRule {
    /// Stable rule identifier.
    pub id: String,
    /// Official reference URL for the rule.
    pub source_url: String,
    /// Whether cross-border transfers require comparable safeguards or consent.
    pub require_comparable_safeguards_or_consent: bool,
    /// Maximum allowed incident reporting window in hours, if defined.
    pub incident_reporting_window_hours: Option<f64>,
}

/// Input payment transition submitted for validation.
#[derive(Debug, Clone, PartialEq)]
pub struct PaymentJourney {
    /// Optional journey identifier; falls back to trimmed `idempotency_key`.
    pub id: Option<String>,
    /// Pattern identifier expected to exist for `platform`.
    pub pattern_id: String,
    /// Target platform of the UI flow.
    pub platform: String,
    /// Caller-provided idempotency key.
    pub idempotency_key: String,
    /// Account debited by the posting.
    pub debit_account: String,
    /// Account credited by the posting.
    pub credit_account: String,
    /// Positive transfer amount in minor currency units.
    pub amount_minor: i64,
    /// Three-letter ISO currency code.
    pub currency: String,
    /// Whether the transfer crosses borders.
    pub cross_border_transfer: bool,
    /// Whether comparable privacy safeguards or consent are present.
    pub comparable_safeguards: bool,
    /// Optional incident reporting delay in hours.
    pub reporting_hours: Option<f64>,
}

/// Validated, normalized ledger posting derived from a payment journey.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedPosting {
    /// Journey identifier (or trimmed idempotency key when omitted).
    pub id: String,
    /// Matched pattern identifier.
    pub pattern_id: String,
    /// Trimmed idempotency key.
    pub idempotency_key: String,
    /// Trimmed debit account identifier.
    pub debit_account: String,
    /// Trimmed credit account identifier.
    pub credit_account: String,
    /// Validated positive minor-unit amount.
    pub amount_minor: i64,
    /// Trimmed uppercase 3-letter ISO currency code.
    pub currency: String,
}

/// Errors returned when a payment journey fails validation or governance checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PaymentValidationError {
    /// One or more required identifier or account fields are empty.
    EmptyInput,
    /// Debit and credit accounts are identical after trimming.
    SameAccounts,
    /// Transfer amount is zero or negative.
    InvalidAmount,
    /// Currency code is not exactly 3 characters after trimming.
    InvalidCurrency,
    /// Pattern ID is not indexed for the requested platform.
    MissingPattern,
    /// Cross-border transfer lacks comparable safeguards or consent.
    PdpaTransferViolation,
    /// Reporting delay exceeds the configured PDPA breach window.
    PdpaBreachWindowViolation,
}

impl fmt::Display for PaymentValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyInput => write!(
                f,
                "patternId, idempotencyKey, debitAccount, and creditAccount are required"
            ),
            Self::SameAccounts => write!(f, "debitAccount and creditAccount must differ"),
            Self::InvalidAmount => write!(f, "amountMinor must be a positive minor-unit integer"),
            Self::InvalidCurrency => write!(f, "currency must be a 3-letter ISO code"),
            Self::MissingPattern => write!(f, "pattern is not indexed for platform"),
            Self::PdpaTransferViolation => {
                write!(
                    f,
                    "cross-border payment violates SG-PDPA-2012-TRANSFER-LIMITATION"
                )
            }
            Self::PdpaBreachWindowViolation => {
                write!(f, "incident window exceeds SG-PDPA-2012-BREACH-3DAYS limit")
            }
        }
    }
}

impl std::error::Error for PaymentValidationError {}

/// Validates one UI payment journey against indexed design patterns and PDPA limits.
pub fn validate_payment_journey(
    patterns: &[IndexedPattern],
    journey: &PaymentJourney,
    rules: &[GovernanceRule],
) -> Result<ValidatedPosting, PaymentValidationError> {
    let key = journey.idempotency_key.trim();
    let debit = journey.debit_account.trim();
    let credit = journey.credit_account.trim();
    let currency = journey.currency.trim().to_uppercase();

    if key.is_empty() || debit.is_empty() || credit.is_empty() || journey.pattern_id.is_empty() {
        return Err(PaymentValidationError::EmptyInput);
    }
    if debit == credit {
        return Err(PaymentValidationError::SameAccounts);
    }
    if journey.amount_minor <= 0 {
        return Err(PaymentValidationError::InvalidAmount);
    }
    if currency.chars().count() != 3 {
        return Err(PaymentValidationError::InvalidCurrency);
    }

    let matched = patterns
        .iter()
        .take(100)
        .find(|item| item.platform == journey.platform && item.id == journey.pattern_id)
        .ok_or(PaymentValidationError::MissingPattern)?;

    if let Some(transfer_rule) = rules
        .iter()
        .find(|rule| rule.id == "SG-PDPA-2012-TRANSFER-LIMITATION")
    {
        if transfer_rule.require_comparable_safeguards_or_consent
            && journey.cross_border_transfer
            && !journey.comparable_safeguards
        {
            return Err(PaymentValidationError::PdpaTransferViolation);
        }
    }

    if let Some(breach_rule) = rules
        .iter()
        .find(|rule| rule.id == "SG-PDPA-2012-BREACH-3DAYS")
    {
        if let Some(max_hours) = breach_rule.incident_reporting_window_hours {
            if max_hours.is_finite() && journey.reporting_hours.unwrap_or(0.0) > max_hours {
                return Err(PaymentValidationError::PdpaBreachWindowViolation);
            }
        }
    }

    let id = match journey.id.as_deref() {
        Some(value) if !value.is_empty() => value.to_string(),
        _ => key.to_string(),
    };

    Ok(ValidatedPosting {
        id,
        pattern_id: matched.id.clone(),
        idempotency_key: key.to_string(),
        debit_account: debit.to_string(),
        credit_account: credit.to_string(),
        amount_minor: journey.amount_minor,
        currency,
    })
}
