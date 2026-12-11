# TokenForge Finals Presenter Script (Target: ~5:00 within assumed 6:00 slot)

> **Slot assumption**: Built around an assumed **6-minute total slot** (~5 minutes spoken + live actions, ~1 minute margin for interruptions/Q&A). Confirm official organizer slot rules before delivery.  
> **Presenter**: Krish Sonpal (`A3-PS024-TC119`, Pandit Deendayal Energy University; Faculty Guide: Dr. Kaushal Shah).

---

## [0:00 – 0:20] Slide 1 — Intro

"Hello everyone. I'm Krish Sonpal from Pandit Deendayal Energy University, team `A3-PS024-TC119`, under the guidance of Dr. Kaushal Shah. We built **TokenForge**: a single-host Privacy Pass issuance and anti-replay gateway using standard blind Type 2 tokens with holder-bound proof of possession."

---

## [0:20 – 0:45] Slide 2 — The Shared-IP Problem

"When students on campus Wi-Fi, a corporate NAT, or a VPN share one public IP address, traditional IP rate limiting treats everyone as one user. One noisy client triggers blocks for everyone else behind that same exit IP.

You could force login cookies on every resource fetch instead, but that lets the resource server track every request you make. Our goal for PS-024 is simple: separate **who gets an allowance** from **which token gets spent**, reject stolen or replayed tokens, and stay strictly honest about where trust lives."

---

## [0:45 – 1:30] Slide 3 & Slide 4 — How Holder-Bound Type 2 & Our Trust Boundary Work

*[Advance to Slide 3]*

"Here is the flow. First, the authenticated application admits a user for a fixed 15-minute UTC window — five uses per principal — without putting that identity inside the tokens. Second, the browser generates five fresh nonextractable P-256 keys, blinds five challenges, and receives five standard RFC 9578 Type 2 blind RSA signatures from our Rust issuer, saved durably in SQLite WAL/FULL.

When the user wants a resource, the browser fetches a fresh 30-second nonce and signs the request with that token's P-256 private key. Crucially, the gateway checks the RSA signature, the bound public key context, and the P-256 signature **before** touching Redis. If a thief copies an unused token off the wire, they lack the holder key — the gateway rejects them before any Redis spend occurs, leaving the owner's token untouched.

*[Advance to Slide 4]*

And here is our actual single-host deployment boundary, without pretending everything is separated across cloud providers: Nginx terminates TLS 1.3 at the edge, our Rust `example-app` handles sessions and forwards to the isolated origin socket, and `tokenforge-admin` cohosts the logical issuer and gateway in one supervised non-root process backed by SQLite and memory-only Redis."

---

## [1:30 – 2:50] Slide 5 + Live Demo — Browser Window 1 & Window 2

*[Switch to Chromium Window 1 — already signed in off-screen as `client-1` on `https://app.localhost:8443`]*

"Let's run this live over verified TLS 1.3. Client 1 is already signed in inside this dedicated profile — no secrets on screen."

1. *[Click **Get allowance**]* "Generating five nonextractable P-256 keys and acquiring five blind-signed tokens... balance is 5, state usable."
2. *[Click **Read protected resource**]* "Reading once delivers our protected brief; balance drops to 4."
3. *[Click **Read protected resource** four more times]* "I'll use the remaining four... down to 0."
4. *[Click **Get allowance** -> shows `admission denied`; reload page]* "Trying again in the same window is denied. Reloading clears the tab wallet, and the quota remains 0 — reloading does not refill your allowance."
5. *[Click **Sign out**]* "Confirmed logout discards the tab wallet after server acknowledgement."

*[Switch to Chromium Window 2 — separate profile signed in off-screen as `client-2`]*

"Now here is Client 2 in an isolated browser profile over the same local deployment."
6. *[Click **Get allowance** -> click **Read protected resource**]* "Client 2 gets its own five-token allowance and delivers the protected resource cleanly."

---

## [2:50 – 3:45] Recorded F02 Theft/Replay & F03 Shared-Egress Evidence

*[Switch to Slide 5 / open static verified F02 & F03 receipts or fallback MP4]*

"Because our live demo, our F02 adversarial harness, and our F03 proxy fixture each bind loopback port 8443 with separate isolated authority, I'll show F02 and F03 from our verified recorded receipts rather than restarting containers on stage.

- In **F02 (`judge-99234b0f25d2`)**, a separate attacker process copies an unused token and tries both its own key and key substitution: both fail with `403 ACCESS_DENIED` and zero spends. The original owner then redeems (`+1` spend and delivery), and immediately replaying that accepted request within the 30-second nonce window returns `403 ALREADY_SPENT` with zero extra delivery. Under a 20-way concurrent copy race, exactly 1 succeeds.
- In **F03 (`egress-747e2afd4ba5`)**, two isolated Docker TypeScript SDK containers traverse a single `CONNECT` proxy and TCP witness that never decrypt TLS: Client A exhausts 5/5 and an alias is refused (`403`), while Client B delivers independently (`6/6`, 53 witness connections)."

---

## [3:45 – 4:35] Slide 6 & Slide 7 — Scoped Results & Honest Limits

*[Advance to Slide 6]*

"We also measured this exact native Chromium + Nginx TLS 1.3 + persistent WSL SQLite path cleanly in F05 (`3ccf1062910a`): across all five provisioned principals, five-token acquisition took a median of **476.70 milliseconds** with non-keepalive TLS, and single resource access across 25 nested deliveries took a median of **53.20 milliseconds**, with 25/25 origin deliveries and Redis spends reconciled. Together with 49 Rust tests, 139 TS contract checks, 20,196 parser checks, and zero hits in our 24-canary F04 sink audit, the core invariants are well-tested.

*[Advance to Slide 7]*

Equally important are our explicit limits: we invent no cryptography, claim no formal unlinkability against our shared single-host TLS/application edge, do not persist wallets across tab reloads, do not auto-prune the ledger past its 10,000-grant cap, and do not claim high availability or multi-node failover."

---

## [4:35 – 5:00] Slide 8 & Controlled Stop — Close

*[Advance to Slide 8; run `node product/scripts/deploy.mjs stop` in terminal if appropriate]*

"A clean stop fences the active generation so uncertainty fails closed rather than double-spending. Everything — slides, runbook, offline bundle, verified receipts, and our fallback recording — is ready for review. Thank you, and I'm happy to take questions."

---

## Quick Q&A Prompts (If Asked During 5:00–6:00 Margin)

- **Why is F05 browser latency ~53 ms / ~477 ms while UDS benchmarks were ~8–21 ms?**  
  Nginx is intentionally configured with `keepalive_timeout 0` and no TLS session tickets/cache (`nginx.conf`), so a 5-token acquisition performs multiple fresh TLS 1.3 handshakes plus WebCrypto keygen, JS RSA blinding, and persistent WSL `ext4` SQLite commits. Those are different paths and never pooled.
- **Does Privacy Pass hide my IP from the server?**  
  No. Nginx sees the transport IP and decrypted HTTP, and `app` forwards `/v2/holder/*` envelopes; we disclose this directly in `PRIVACY_THREAT_MODEL.md`. What blind signatures break is direct linkage between admission and anonymous redemption when honest users share the cohort.
- **What happens if a client reloads or loses network mid-redemption?**  
  Reload drops the volatile JS heap wallet without quota refund. If issuance fails after admission, exact retry recovers the durable `IssueResponse` while active; if redemption loses the network after dispatch (`wallet.shift()`), the token is stranded with no automatic refund to avoid double-spending an already-executed origin call.
- **What happened to ARC from regionals?**  
  Legacy IP and ARC work remain preserved separately under `src/`; finals focuses exclusively on the production-packaged Holder-Bound Type 2 Rust/TS architecture under `product/`.
