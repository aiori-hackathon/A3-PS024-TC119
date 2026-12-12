mod support;
use tokenforge_issuer::{Ledger, server};

#[test]
fn format3_rejects_legacy_open_and_binds_activation_once() {
    let fixture = support::Harness::new(false);
    let mut ledger = Ledger::open(
        &fixture.root.join("state"),
        &fixture.policy,
        server::now().unwrap(),
    )
    .unwrap();
    ledger
        .stage_initial(&[1; 32], &[2; 32], server::now().unwrap())
        .unwrap();
    ledger.enable_separated().unwrap();
    drop(ledger);
    assert!(
        Ledger::open(
            &fixture.root.join("state"),
            &fixture.policy,
            server::now().unwrap()
        )
        .is_err()
    );
    let mut ledger = Ledger::open_separated(
        &fixture.root.join("state"),
        &fixture.policy,
        server::now().unwrap(),
    )
    .unwrap();
    assert_eq!(ledger.coordinator_binding().unwrap(), None);
    ledger
        .activate_separated(&"11".repeat(16), &"22".repeat(32), server::now().unwrap())
        .unwrap();
    assert!(
        ledger
            .activate_separated(&"33".repeat(16), &"44".repeat(32), server::now().unwrap())
            .is_err()
    );
    assert_eq!(
        ledger.coordinator_binding().unwrap(),
        Some(("11".repeat(16), "22".repeat(32)))
    );
    drop(ledger);
    let db = rusqlite::Connection::open(fixture.root.join("state/ledger.sqlite3")).unwrap();
    db.execute("DELETE FROM coordinator_bindings", []).unwrap();
    drop(db);
    assert!(
        Ledger::open_separated(
            &fixture.root.join("state"),
            &fixture.policy,
            server::now().unwrap()
        )
        .is_err()
    );
}
