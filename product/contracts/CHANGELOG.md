# Contract changes

## TF-HOLDER-2.0.0 — 7 December 2026

- Initial standalone holder product profile, separate from regional-v1.
- Frozen policy/epoch identity, private batch-bound admission and exact retry
  bindings, unsigned proof context, nonce, spend identity, errors and admin CAS.
- Shared structural schema/generated Rust/TS types, semantic validators and
  independent public/synthetic golden fixtures.
- RFC 9578 Type 2 token and legacy IP/ARC contracts are unchanged.

Changes to accepted bytes or meanings require explicit migration and new
fixtures; this file records protocol decisions, not implemented service features.
