# TokenForge finals speech

About four minutes at a natural pace. Use slides 1–9; slide 10 is for questions. Practise with the official slot before the event. The live clicks are in [the demo guide](../../docs/FINALS_LIVE_DEMO.md).

## 1 — Introduction

Good morning. I’m Krish Sonpal from Pandit Deendayal Energy University, presenting TokenForge. Our faculty guide is Dr. Kaushal Shah. Mihir Goswami contributed to the regional implementation.

TokenForge gives independent users fair access behind a shared IP, with holder protection and replay prevention.

## 2 — The problem

Imagine a college network or a VPN. Many people use the same public IP address. One busy client can use the shared allowance, and the next genuine client gets blocked without making any earlier request.

We will first show this with our IP baseline. Then we will show how TokenForge gives each admitted client an independent allowance, while keeping account login separate from resource access.

## 3 — Architecture

These are real container boundaries. Five clients run our TypeScript SDK. Their requests pass through one shared proxy and a TLS router.

There are two separate Rust gateways, one protected resource and a separate Rust issuer. The app handles admission. Both gateways share replay Redis, while the issuer uses its own Redis store. A private coordinator manages the active authorization context.

One browser window controls the clients; it does not replace those separate services.

## 4 — Vouchers and tokens

The demo separates three actions. First, get vouchers. By default, each principal can receive five individual vouchers per minute. Each voucher must be exchanged within forty-five seconds. Obtaining vouchers does not add tokens to the wallet.

Next, choose how many tokens to obtain. Each voucher authorizes one token. The client prepares a fresh holder key, obtains a gateway challenge, blinds its request and finalizes the issuer’s response. Issued tokens remain valid for up to ten minutes.

Voucher expiry does not refill the quota. A new quota period begins automatically. Tokens from an earlier period may still be valid.

## 5 — Holder protection

Before redemption, the gateway supplies a fresh nonce. The client signs the token and intended request with its holder private key. The gateway verifies this proof before spending the token.

In our demonstration, Client D tries a controlled copy of Client E’s token using an unrelated key. D is refused without spending the token. E then redeems that same token successfully. This protects against copied token bytes; losing the holder private key as well is outside this protection.

## 6 — Double spending

We also race the exact same token against both gateways. Each request has a different redemption nonce and a valid holder proof. Despite that, both requests refer to the same spendable token.

One gateway succeeds. The other receives already spent. We confirm one spend and one resource arrival using independent counters.

## 7 — Recovery

We distinguish two failures. Restarting only the issuer preserves its separate store, including quota accounting and completed issuance responses.

Losing replay history is more serious. We close the old generation, explicitly establish a successor and keep issuer quota accounting. Old credentials remain invalid. The wallet shows those tokens as retired, rather than silently making them usable again.

## 8 — Evidence

The live screen shows client results and service events. Recorded receipts also tie tests to their source and include independent origin and spend observations. Earlier performance measurements keep their original scope; we do not present them as measurements of this exact deployment.

## 9 — Contribution and close

Our contribution is a working integration: per-token holder binding, proof before spending, shared replay protection, recoverable issuance and explicit recovery boundaries.

This can help services used through colleges, offices and VPNs. It builds on Privacy Pass rather than introducing a new signing primitive. It remains a single-host deployment, with its limits documented.

Thank you. I’ll now show the IP problem and the TokenForge solution.
