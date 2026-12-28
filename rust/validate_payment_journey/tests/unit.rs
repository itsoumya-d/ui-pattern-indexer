use validate_payment_journey::*;

fn base_patterns() -> Vec<IndexedPattern> {
    vec![
        IndexedPattern {
            id: "pat-checkout-ios".to_string(),
            platform: "ios".to_string(),
        },
        IndexedPattern {
            id: "pat-transfer-android".to_string(),
            platform: "android".to_string(),
        },
    ]
}

fn base_rules() -> Vec<GovernanceRule> {
    vec![
        GovernanceRule {
            id: "SG-PDPA-2012-TRANSFER-LIMITATION".to_string(),
            source_url: "https://sso.agc.gov.sg/Act/PDPA2012".to_string(),
            require_comparable_safeguards_or_consent: true,
            incident_reporting_window_hours: None,
        },
        GovernanceRule {
            id: "SG-PDPA-2012-BREACH-3DAYS".to_string(),
            source_url: "https://www.pdpc.gov.sg/".to_string(),
            require_comparable_safeguards_or_consent: false,
            incident_reporting_window_hours: Some(72.0),
        },
    ]
}

fn base_journey() -> PaymentJourney {
    PaymentJourney {
        id: Some("j-1".to_string()),
        pattern_id: "pat-checkout-ios".to_string(),
        platform: "ios".to_string(),
        idempotency_key: "idem-1".to_string(),
        debit_account: "acct-a".to_string(),
        credit_account: "acct-b".to_string(),
        amount_minor: 1500,
        currency: "sgd".to_string(),
        cross_border_transfer: false,
        comparable_safeguards: false,
        reporting_hours: None,
    }
}

#[test]
fn normal_payment_normalizes_currency_and_whitespace() {
    let mut journey = base_journey();
    journey.idempotency_key = "  idem-1  ".to_string();
    journey.debit_account = " acct-a ".to_string();
    journey.credit_account = " acct-b ".to_string();
    journey.currency = "  sgd ".to_string();
    journey.id = None;
    let out = validate_payment_journey(&base_patterns(), &journey, &base_rules());
    assert_eq!(
        out,
        Ok(ValidatedPosting {
            id: "idem-1".to_string(),
            pattern_id: "pat-checkout-ios".to_string(),
            idempotency_key: "idem-1".to_string(),
            debit_account: "acct-a".to_string(),
            credit_account: "acct-b".to_string(),
            amount_minor: 1500,
            currency: "SGD".to_string(),
        })
    );
}

#[test]
fn empty_required_field_is_rejected() {
    let mut journey = base_journey();
    journey.idempotency_key = "   ".to_string();
    assert_eq!(
        validate_payment_journey(&base_patterns(), &journey, &base_rules()),
        Err(PaymentValidationError::EmptyInput)
    );
}

#[test]
fn zero_and_negative_amounts_are_rejected() {
    let mut zero = base_journey();
    zero.amount_minor = 0;
    assert_eq!(
        validate_payment_journey(&base_patterns(), &zero, &base_rules()),
        Err(PaymentValidationError::InvalidAmount)
    );
    let mut negative = base_journey();
    negative.amount_minor = -1;
    assert_eq!(
        validate_payment_journey(&base_patterns(), &negative, &base_rules()),
        Err(PaymentValidationError::InvalidAmount)
    );
}

#[test]
fn invalid_currency_length_and_same_accounts_are_rejected() {
    let mut bad_ccy = base_journey();
    bad_ccy.currency = "SG".to_string();
    assert_eq!(
        validate_payment_journey(&base_patterns(), &bad_ccy, &base_rules()),
        Err(PaymentValidationError::InvalidCurrency)
    );
    let mut same = base_journey();
    same.credit_account = "acct-a".to_string();
    assert_eq!(
        validate_payment_journey(&base_patterns(), &same, &base_rules()),
        Err(PaymentValidationError::SameAccounts)
    );
}

#[test]
fn invalid_platform_pattern_mismatch_is_rejected() {
    let mut journey = base_journey();
    journey.pattern_id = "pat-transfer-android".to_string();
    assert_eq!(
        validate_payment_journey(&base_patterns(), &journey, &base_rules()),
        Err(PaymentValidationError::MissingPattern)
    );
}

#[test]
fn invalid_pdpa_transfer_and_breach_window_are_rejected() {
    let mut transfer = base_journey();
    transfer.cross_border_transfer = true;
    transfer.comparable_safeguards = false;
    assert_eq!(
        validate_payment_journey(&base_patterns(), &transfer, &base_rules()),
        Err(PaymentValidationError::PdpaTransferViolation)
    );
    let mut breach = base_journey();
    breach.reporting_hours = Some(72.5);
    assert_eq!(
        validate_payment_journey(&base_patterns(), &breach, &base_rules()),
        Err(PaymentValidationError::PdpaBreachWindowViolation)
    );
}

#[test]
fn unicode_identifiers_are_preserved() {
    let mut journey = base_journey();
    journey.id = Some("café-1".to_string());
    journey.idempotency_key = "idem-東京".to_string();
    journey.debit_account = "ops-café".to_string();
    journey.credit_account = "vault-東京".to_string();
    let out = validate_payment_journey(&base_patterns(), &journey, &base_rules());
    assert!(out.is_ok());
}
