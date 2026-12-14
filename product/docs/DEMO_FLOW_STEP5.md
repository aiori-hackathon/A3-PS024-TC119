# Demo-Flow Step 5: Shared Timeline, Status Badges, Filters & Live Observations

Step 5 upgrades the single shared `#events` timeline in the operator panel (`product/control/`) while preserving the existing `#071321`/`#0e2033`/`#63e4cb` theme, Step 2–4 workflows, native `tf-demo-event-1` schema, and `R` (`15` roles) / `S` (`14` roles) architecture.

## Timeline Semantics & Attribution

- **Single bounded table:** Retains the latest `200` events in chronological receive order (oldest to newest, follow-latest at the bottom), deduplicated by monotonic controller event ID `id` across SSE snapshots and reconnects.
- **Explicit drop accounting:** `Dropped: N` counts real controller ring evictions (`events_dropped`). Filtering never alters retained history or drop counts. Native `tf-demo-event-1` service-side `dropped` counters (`source_events_dropped`) are tracked separately per service role.
- **Honest source & clock separation:** Native service events (`a`, `b`, `issuer`, `origin`, `coordinator`) preserve `client: null` and never receive `demo_ref` or fabricated client attribution. Controller receive time (`at`) is displayed distinctly from native service `emitted_at` (`svc <time>`). `elapsed_ms` is recorded only for intervals measured within the controller action.
- **Status vocabulary:** `PENDING`, `CONFIRMED`, `REFUSED`, `UNCERTAIN`, and `INFO`. Intermediate service milestones (such as `proof_verified` or `resource_prepared`) remain `INFO` rather than being promoted to end-to-end `CONFIRMED` outcomes.

## Filters, Autoscroll & Live Counters

- **Source filter:** `All sources`, `Client A`–`Client E`, `Services (all)`, `Gateway A`, `Gateway B`, `Rust issuer`, `Protected resource`, `Controller`.
- **Category filter:** `All categories`, `Acquisition`, `Access`, `Holder/race`, `Recovery`, `Refusals` (`status === 'REFUSED'`). Generic unattributed service events (`request_received`, `request_refused`) remain `category: 'system'` rather than being forced into a false category or client.
- **Autoscroll & DOM stability:** Follows the latest row only while `Auto-scroll` is checked and the viewport is at the bottom edge. Scrolling up pauses autoscroll without jumping back on new SSE snapshots and reveals `Resume latest`. SSE reconnects never trigger `/api/action` or reset `#count` or filter selections.
- **Live counters:** Independent origin arrivals, resources handled, Redis spends, common proxy exit, voucher state/deadlines, and token counts/deadlines stay separate; unknown observations stay unknown.

## Verification Commands

```powershell
node product/scripts/check-demo-flow-step5-unit.mjs
node product/scripts/build-demo-flow.mjs
node product/scripts/check-demo-flow-step5.mjs
node product/scripts/verify-demo-flow-step5.mjs product/docs/step5-demo-flow-receipt.json --require-pass
```

Step 5 receipt: `product/docs/step5-demo-flow-receipt.json` (`tf-demo-flow-step5-1`). Step 6 remains unstarted.
