//! Parity: the crate must agree with the original `validatePaymentJourney` on every case of `fixtures/validate_payment_journey.json`.
use serde_json::Value;

/// One case. `args` holds the arguments of the original function, in order.
/// An input that the crate refuses must give `Err`.
fn run_case(args: &[Value]) -> Result<Value, String> {
    let patterns = args[0]
        .as_array()
        .ok_or("patterns")?
        .iter()
        .map(|item| {
            Ok(validate_payment_journey::IndexedPattern {
                id: item["id"].as_str().ok_or("pattern.id")?.to_string(),
                platform: item["platform"]
                    .as_str()
                    .ok_or("pattern.platform")?
                    .to_string(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let j = &args[1];
    let journey = validate_payment_journey::PaymentJourney {
        id: j.get("id").and_then(Value::as_str).map(ToString::to_string),
        pattern_id: j["patternId"].as_str().ok_or("patternId")?.to_string(),
        platform: j["platform"].as_str().ok_or("platform")?.to_string(),
        idempotency_key: j["idempotencyKey"]
            .as_str()
            .ok_or("idempotencyKey")?
            .to_string(),
        debit_account: j["debitAccount"]
            .as_str()
            .ok_or("debitAccount")?
            .to_string(),
        credit_account: j["creditAccount"]
            .as_str()
            .ok_or("creditAccount")?
            .to_string(),
        amount_minor: j["amountMinor"].as_i64().ok_or("amountMinor")?,
        currency: j["currency"].as_str().ok_or("currency")?.to_string(),
        cross_border_transfer: j
            .get("crossBorderTransfer")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        comparable_safeguards: j
            .get("comparableSafeguards")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        reporting_hours: j.get("reportingHours").and_then(Value::as_f64),
    };

    let rules = args[2]
        .as_array()
        .ok_or("rules")?
        .iter()
        .map(|rule| {
            let values = rule.get("values");
            Ok(validate_payment_journey::GovernanceRule {
                id: rule["id"].as_str().ok_or("rule.id")?.to_string(),
                source_url: rule["source_url"]
                    .as_str()
                    .ok_or("rule.source_url")?
                    .to_string(),
                require_comparable_safeguards_or_consent: values
                    .and_then(|v| v.get("require_comparable_safeguards_or_consent"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                incident_reporting_window_hours: values
                    .and_then(|v| v.get("incident_reporting_window_hours"))
                    .and_then(Value::as_f64),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let answer = validate_payment_journey::validate_payment_journey(&patterns, &journey, &rules)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "id": answer.id,
        "patternId": answer.pattern_id,
        "idempotencyKey": answer.idempotency_key,
        "debitAccount": answer.debit_account,
        "creditAccount": answer.credit_account,
        "amountMinor": answer.amount_minor,
        "currency": answer.currency,
    }))
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
            match (x.as_f64(), y.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1.0),
                _ => false,
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn parity_with_the_original_on_every_case() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/validate_payment_journey.json"
    );
    let text = std::fs::read_to_string(path).expect("the fixtures file");
    let data: Value = serde_json::from_str(&text).expect("valid JSON");
    let cases = data["cases"].as_array().expect("a list of cases");
    assert!(cases.len() >= 10, "only {} cases", cases.len());
    for case in cases {
        let args = case["args"].as_array().expect("a list of arguments");
        match (run_case(args), case.get("expected")) {
            (Ok(got), Some(want)) => {
                assert!(same(&got, want), "{}: got {got}, want {want}", case["name"])
            }
            (Err(_), None) => {}
            (got, want) => panic!("{}: got {got:?}, want {want:?}", case["name"]),
        }
    }
}
