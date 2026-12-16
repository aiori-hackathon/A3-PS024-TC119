# TokenForge Issuer Redis — Step 6 Final Checkout Acceptance Results

**State:** **`PASS`** (`128.4s` on clean frozen commit `b9088466e504896e3476903aec5cbebf131d3091`, `dirty: false`, `unchanged_at_finish: true`, `normal_binaries_unchanged: true`).
**Primary checkout mode:** **`redis` (`Profile R`, `15` Compose roles)** via `node product/scripts/serve-five-clients.mjs` using `--release` binaries under `product/rust/target/step5-storage/release`.
**Explicit alternative mode:** **`sqlite` (`Profile S`, `14` Compose roles)** via `--issuer-storage sqlite` on the same `--release` binaries.

- **Decision record:** [ISSUER_STORAGE_FINAL_DECISION.md](ISSUER_STORAGE_FINAL_DECISION.md)
- **Six-minute demo guide:** [FINALS_CURRENT_DEMO.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_CURRENT_DEMO.md)
- **Tracked Step 6 receipt:** [step6-issuer-redis-acceptance-receipt.json](step6-issuer-redis-acceptance-receipt.json) · [SHA-256](step6-issuer-redis-acceptance-receipt.sha256) (`5cd720d00397326e44dfa8f9b48914c2489a8e2bd551213071a1798592778113`)
- **Raw local artifacts & UI screenshots (ignored):** `product/evidence/issuer-redis-step6-1a273b0589f/report.json`, `panel-r.png`, `panel-s.png`
- **Preserved prior receipts (unchanged):** Step 3 (`0140842`), Step 4 (`271e9d3`, `16/16 RED`), Step 5 (`39ff4cd`, `PASS`, `target_met: false`)

---

## 1. Automated CLI & Release-Artifact Checks

- `default_r_uses_release_dir`: `parseServeArgs([], { isPackaged: false })` selects `issuerStorage = "redis"` and `product/rust/target/step5-storage/release`.
- `explicit_r_accepted` & `explicit_s_uses_release_dir`: `--issuer-storage redis` and `--issuer-storage sqlite` select the matching backend with release artifacts (never falling back silently to `target/debug/` or `target/step3-redis/debug`).
- `invalid_storage_refused`, `invalid_flag_refused`, `path_traversal_refused`: rejected cleanly (`..`, `/abs`, unknown flags, unsupported storage backends; verified both via `parseServeArgs` and `serve-five-clients.mjs` subprocess).
- `missing_build_refused_without_fallback`: tested against an empty temp directory — refuses launch clearly rather than auto-compiling or reusing stale debug binaries.
- `packaged_sqlite_only_enforced`: simulated `isPackaged: true` mode defaults to `sqlite` with `binariesDir = null` and rejects `--issuer-storage redis` and `--binaries-dir`.

---

## 2. Live Native Headless Chrome UI + Compose Acceptance

Executed via real headless Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`, `playwright-core`) against the actual loopback `createControlServer` UI (`PORT=0`, real `FiveCompose` containers, isolated networks, TLS 1.3 ingress, proxy, gateways, and coordinator):

| Check | Primary Release `R` (`redis`, `48.2s`) | Explicit Release `S` (`sqlite`, `32.5s`) |
| --- | --- | --- |
| Compose services started | **`15`** roles (includes `issuer-redis`) | **`14`** roles (excludes `issuer-redis`) |
| Visible `#backend-mode` UI text | `separate memory-only Redis (15 roles...)` | `durable SQLite WAL/FULL (14 roles...)` |
| Coordinator authority & common proxy egress | `ACTIVE`, `issuer_available: true`, `common_egress: true` | `ACTIVE`, `issuer_available: true`, `common_egress: true` |
| A acquisition & access | `5` delivered, `6th` refused locally (`NO_TOKEN`), `"TokenForge protected research brief"` displayed (`5/5/5`) | `5` acquired, `1` delivered (`1/1/1`) |
| A exhausted & fresh alias refusal | `ALLOWANCE_REFUSED` on both repeated `A` acquire and fresh `A` alias acquire | — |
| B independence after A exhaustion | `B` acquired `5`, delivered `1` (`6/6/6` cumulative) | — |
| E controlled holder-protection flow | `PASS` (`REFUSED_WITHOUT_SPEND` at `6/6/6`, then `DELIVERED` at `7/7/7`) | — |
| Chrome page errors & identity continuity | `0` page errors, `identities_unchanged: true` | `0` page errors, `identities_unchanged: true` |
| Stop & owned cleanup | `STOPPED`, `fence: true`, `removed: true`, `#start` disabled | `STOPPED`, `fence: true`, `removed: true` |

All owned Docker prefixes (`tokenforge-t04-0c04701a50`, `tokenforge-t04-7edbda615e`) verified `{ containers: 0, volumes: 0, networks: 0 }`. One earlier inconclusive pre-PASS run (`product/evidence/issuer-redis-step6-1a273afeed7/report.json`, commit `0f081e8`, missing `join` import at `cli-checks` before fix commit `b908846`) is retained honestly.

---

## 3. Distinction Between Automated Verification and Manual Finalization

- **Verified cleanly by automation:** Unit HTTP/controller checks (`check-five-control.mjs`), Compose/event schema checks (`check-five-compose.mjs`), Step 6 verifier & negative tests (`check-issuer-redis-verifier-step6.mjs`), native headless Chrome + Docker Compose UI acceptance (`check-issuer-redis-step6.mjs`), and unchanged Step 3/4/5 receipts.
- **Explicitly NOT completed by automation (remain manual/deferred):**
  1. Krish's live six-minute timed presenter rehearsal (`human_rehearsal_completed: false` in receipt).
  2. Physical network-disconnected laptop rehearsal after caching.
  3. Final `main` merge, portable offline release bundle refresh, and slide/video media export (explicitly deferred until after Krish's Step 6 review).
