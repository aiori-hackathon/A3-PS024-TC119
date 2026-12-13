# TokenForge finals speech - separate topology

Use slides 1-8; keep 9-10 for questions. Warm the service before the timed slot.
This narration is roughly three minutes before pauses and live clicks. Confirm
the official slot and rehearse the full flow; do not read every slide aloud.

## Opening and problem

Hello, I am Krish Sonpal from PDEU, presenting TokenForge for PS-024.

Imagine five people using the same college network. One person sends too many
requests. If the service limits their shared IP address, the other four can lose
access too. Our goal is to limit an admitted user's allowance without attaching
their login identity to every resource request.

## How it works

We use standard Privacy Pass Type 2 tokens. The issuer signs blinded inputs,
so issuance and redemption do not carry the same visible token value.

We also add holder protection. Each token has a fresh client key. When a client
uses the token, it signs the request context and a fresh server nonce. The
gateway checks that proof before recording the token as spent. A copied token
alone should not consume its owner's access.

Admission and redemption have different jobs. Admission knows the principal
and its window allowance. The gateway checks an anonymous token and its proof,
then makes one atomic claim in the shared Redis cache.

## Architecture and live demonstration

These boxes are actual separate containers. We have five client processes, one
shared proxy, two Rust gateways, a separate Rust issuer and a separate resource.
The issuer uses its private SQLite ledger. Both gateways share one replay cache.
A private coordinator controls their authority. The browser controls these
clients; it is not pretending that five tabs are five network clients.

[Switch to the warmed panel.]

Client A gets five tokens. I ask it to perform six accesses. Five resources are
delivered. The sixth has no token, so the SDK does not send another redemption.
Now I ask for another allowance: the issuer refuses it for this principal.

Client B uses the same proxy exit, but it can still get its own allowance and
receive the resource. C, D and E work in the same way. These origin and Redis
counters are independent observations of the work that actually happened.
Refreshing this panel keeps the existing container wallets and service alive.

[Show recorded component evidence if time permits.]

These are separately recorded checks from the displayed source. They verify
that invalid holder proof leaves the owner usable, both gateways share one
spend decision, and an issuer-only restart can return the exact saved response
without granting another allowance. I am showing these as recorded evidence,
not claiming that those tests just ran through this button.

## Contribution and close

Our contribution is the complete integration: standard blind tokens, per-token
holder protection, principal-based admission, shared replay prevention and
explicit recovery and shutdown rules, with a usable single-window demo.

We keep the limits clear. The TLS edge sees decrypted requests. This is one
trusted host, and two gateways do not make it a highly available service. Lost
wallets and uncertain resource responses do not automatically earn refunds.

The replacement has a prebuilt offline kit and source-bound verification.
Earlier latency numbers keep their original deployment scope; our next cost
study measures the extra issuer recovery work directly.

Thank you. I am ready for your questions.

## Delivery evidence (not spoken)

The fallback MP4 is an edited automated checkpoint walkthrough of a real run,
with three-second holds; its cuts and duration do not represent operation latency.
For the current source-bound acceptance and the failed/inconclusive history,
see product/docs/TOPOLOGY_RELEASE_ACCEPTANCE.md in the checkout. In the offline
kit, topology-evidence.json lists the hashes for original verification receipts.
The runtime verifier binds the runtime; the delivery verifier additionally binds
these six presentation files. Human rehearsals and physical disconnection remain
separate checklist items until Krish records them.
