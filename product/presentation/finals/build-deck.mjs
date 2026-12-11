// Generates editable TokenForge-Finals-2026.pptx using @oai/artifact-tool, validates
// package integrity & geometry, and exports native vector PDF via local PowerPoint COM.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Presentation, PresentationFile} from 'file:///C:/Users/krish/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';
import {finalizePresentation} from 'file:///C:/Users/krish/.codex/plugins/cache/openai-primary-runtime/presentations/26.1130.10127/skills/presentations/container_tools/artifact_tool_utils.mjs';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const buildTmp = resolve(repoRoot, 'product/.runtime/deck-build');
const pdfPagesDir = resolve(buildTmp, 'pdf-pages');
const skillDir = 'C:/Users/krish/.codex/plugins/cache/openai-primary-runtime/presentations/26.1130.10127/skills/presentations';
const pythonExe = 'C:/Users/krish/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe';
const pdftoppmExe = 'C:/Users/krish/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/poppler/Library/bin/pdftoppm.exe';
const archPng = resolve(here, 'architecture-trust-boundary.png');
const outPptx = resolve(here, 'TokenForge-Finals-2026.pptx');
const outPdf = resolve(here, 'TokenForge-Finals-2026.pdf');

assert.ok(existsSync(archPng), 'Run render-architecture.mjs before build-deck.mjs');

const C = {
  bg: '#071423',
  card: '#10243B',
  cardAlt: '#152E4A',
  border: '#2D5278',
  white: '#F4F8FF',
  muted: '#B4CAE0',
  cyan: '#5CDDD6',
  emerald: '#72E6B1',
  amber: '#FFC76B',
  red: '#FF8C8C',
  darkPill: '#0D2238'
};

const pres = Presentation.create({slideSize: {width: 1280, height: 720}});

function box(slide, x, y, w, h, {fill = C.card, line = C.border, lineWidth = 1.5, radius = true} = {}) {
  return slide.shapes.add({
    geometry: radius ? 'roundRect' : 'rect',
    name: `panel-${Math.round(x)}-${Math.round(y)}`,
    position: {left: x, top: y, width: w, height: h},
    fill: {color: fill},
    line: line ? {color: line, width: lineWidth} : {fill: 'none', width: 0}
  });
}

function txt(slide, text, x, y, w, h, {size = 20, color = C.white, bold = false, align = 'left', vAlign = 'top'} = {}) {
  const s = slide.shapes.add({
    geometry: 'textbox',
    name: text.slice(0, 40).replace(/\s+/g, ' '),
    position: {left: x, top: y, width: w, height: h},
    fill: 'none',
    line: {fill: 'none', width: 0}
  });
  s.text = text;
  s.text.style = {
    typeface: 'Arial',
    fontSize: size,
    color,
    bold,
    alignment: align,
    verticalAlignment: vAlign,
    autoFit: 'none',
    wrap: 'square',
    insets: 0
  };
  return s;
}

function addChrome(index, total, section, title, subtitle, notes) {
  const s = pres.slides.add();
  s.background.fill = C.bg;
  txt(s, section.toUpperCase(), 56, 30, 820, 24, {size: 16, color: C.cyan, bold: true});
  txt(s, 'TOKENFORGE · A3-PS024-TC119', 880, 30, 344, 24, {size: 16, color: C.muted, bold: true, align: 'right'});
  txt(s, title, 56, 56, 1168, 52, {size: 36, color: C.white, bold: true});
  if (subtitle) txt(s, subtitle, 56, 110, 1168, 30, {size: 18, color: C.muted});
  txt(s, 'Pandit Deendayal Energy University · PS-024 Finals', 56, 682, 760, 22, {size: 14, color: C.muted});
  txt(s, `${String(index).padStart(2, '0')} / ${String(total).padStart(2, '0')}`, 1100, 682, 124, 22, {size: 14, color: C.muted, align: 'right'});
  if (notes) s.speakerNotes.text = notes;
  return s;
}

const TOTAL = 10;

// SLIDE 1 — Title
{
  const s = pres.slides.add();
  s.background.fill = C.bg;
  box(s, 56, 56, 290, 40, {fill: '#113442', line: C.cyan, lineWidth: 1.5});
  txt(s, 'A3-PS024-TC119 · PS-024', 56, 63, 290, 26, {size: 18, color: C.cyan, bold: true, align: 'center'});
  txt(s, 'TokenForge', 56, 132, 1168, 96, {size: 76, color: C.white, bold: true});
  txt(s, 'Holder-Bound Privacy Pass &\nAnti-Replay Gateway', 56, 236, 1080, 108, {size: 40, color: C.cyan, bold: true});
  txt(s, 'Single-host Rust services, nonextractable WebCrypto wallet, and atomic spend defense.', 56, 368, 1080, 44, {size: 22, color: C.muted});

  box(s, 56, 468, 1168, 168, {fill: C.card, line: C.border});
  txt(s, 'PRESENTER & DEVELOPER', 82, 488, 360, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, 'Krish Sonpal\nPDEU · Sole Finals Presenter', 82, 522, 380, 76, {size: 24, color: C.white, bold: true});

  txt(s, 'FACULTY GUIDE', 500, 488, 280, 24, {size: 14, color: C.amber, bold: true});
  txt(s, 'Dr. Kaushal Shah\nAssistant Professor, CSE', 500, 522, 320, 76, {size: 22, color: C.white, bold: true});

  txt(s, 'HISTORICAL CREDIT', 850, 488, 340, 24, {size: 14, color: C.muted, bold: true});
  txt(s, 'Regional implementation:\nMihir Goswami (src/ preserved)', 850, 522, 350, 76, {size: 18, color: C.muted});

  txt(s, '01 / 10', 1100, 678, 124, 24, {size: 14, color: C.muted, align: 'right'});
  s.speakerNotes.text = 'Cue [0:00-0:20]: Introduce TokenForge (A3-PS024-TC119, PDEU), Krish Sonpal presenting (target ~5 min inside assumed 6-min slot; confirm with organizers), Dr. Kaushal Shah as faculty guide, and acknowledge historical regional contributions by Mihir Goswami.';
}

// SLIDE 2 — Problem
{
  const s = addChrome(
    2, TOTAL,
    'Problem Statement',
    'Shared Network Exits Break IP Rate Limiting',
    'Treating one public IP as one user punishes innocent peers; forcing per-click tracking removes privacy.',
    'Cue [0:20-0:45]: Frame the college Wi-Fi / VPN / Private Relay shared-egress dilemma and why PS-024 forbids IP-based quotas or invented cryptography.'
  );

  box(s, 56, 168, 370, 360, {fill: C.card, line: C.red});
  txt(s, '1 · IP RATE LIMITING FAILS', 80, 190, 322, 24, {size: 14, color: C.red, bold: true});
  txt(s, 'Shared Egress\nCollateral Block', 80, 224, 322, 72, {size: 28, color: C.white, bold: true});
  txt(s, 'Campus Wi-Fi, NAT, VPNs, and relays place many honest users behind one exit IP.\n\nWhen Client A exhausts a budget, Client B gets HTTP 429 despite zero abuse.', 80, 312, 322, 185, {size: 18, color: C.muted});

  box(s, 455, 168, 370, 360, {fill: C.card, line: C.amber});
  txt(s, '2 · COOKIE LOGIN TRACKS EVERY CLICK', 479, 190, 322, 24, {size: 14, color: C.amber, bold: true});
  txt(s, 'Session Cookies Leak\nAccess Activity', 479, 224, 322, 72, {size: 28, color: C.white, bold: true});
  txt(s, 'Putting login cookies on every protected resource fetch lets the resource service link every read to an account.\n\nAnonymous bearer tokens avoid cookies, but a copied token can still be stolen.', 479, 312, 322, 185, {size: 18, color: C.muted});

  box(s, 854, 168, 370, 360, {fill: C.card, line: C.emerald});
  txt(s, '3 · TOKENFORGE GOAL (PS-024)', 878, 190, 322, 24, {size: 14, color: C.emerald, bold: true});
  txt(s, 'Principal Quota +\nPossession + Replay', 878, 224, 322, 72, {size: 28, color: C.white, bold: true});
  txt(s, '• Quota keyed to admitted principal\n• Standard RFC 9578 Type 2 blind tokens\n• Per-token nonextractable P-256 key\n• Atomic Redis single-spend before origin\n• Honest single-host trust boundaries', 878, 312, 322, 185, {size: 18, color: C.white});

  box(s, 56, 554, 1168, 96, {fill: '#0D2034', line: C.cyan});
  txt(s, 'Core Design Rule: Separate who gets an allowance (admission) from which token is redeemed (blinded Type 2), and require live proof of possession before spending Redis replay state.', 80, 578, 1120, 52, {size: 20, color: C.white, bold: true});
}

// SLIDE 3 — Normal Flow & Holder-Bound Proof
{
  const s = addChrome(
    3, TOTAL,
    'Protocol Flow & Holder Binding',
    'Standard Blind Issuance + Proof Checked Before Spend',
    'Uses RFC 9578 Type 2 RSA-2048 bytes unmodified, bound at runtime via challenge context & P-256 ECDSA.',
    'Cue [0:45-1:30]: Walk left-to-right across the 5 stages, emphasizing that proof verification runs BEFORE Redis SET NX so a failed thief attempt spends zero owner tokens.'
  );

  const steps = [
    ['01 · ADMISSION', 'App checks session\n& 15-min UTC quota.\nRegisters 5-token grant\nin SQLite WAL/FULL.', C.cyan],
    ['02 · BLIND ISSUE', 'Browser generates\n5 P-256 keys, fetches\nprepared challenges,\nblinds & gets RSA sigs.', C.cyan],
    ['03 · TAB WALLET', 'Browser unblinds\n5 tokens (354B each).\nPrivate keys & tokens\nstay in tab heap only.', C.emerald],
    ['04 · HOLDER PROOF', 'On read: fetches fresh\n30s nonce; signs\ncontext + token + nonce\nwith P-256 key.', C.amber],
    ['05 · GATEWAY + REDIS', 'Verifies RSA + HMAC\n+ ECDSA BEFORE atomic\nSET NX PXAT spend.\nGET /private/resource.', C.emerald]
  ];
  steps.forEach(([head, body, col], i) => {
    const x = 56 + i * 240;
    box(s, x, 162, 212, 218, {fill: C.card, line: col});
    txt(s, head, x + 16, 178, 180, 24, {size: 14, color: col, bold: true});
    txt(s, body, x + 16, 210, 180, 158, {size: 16, color: C.white});
    if (i < 4) txt(s, '→', x + 214, 250, 26, 40, {size: 26, color: C.cyan, bold: true, align: 'center'});
  });

  box(s, 56, 402, 572, 250, {fill: C.cardAlt, line: C.amber});
  txt(s, 'WHY COPYING UNUSED TOKENS FAILS', 80, 422, 524, 24, {size: 14, color: C.amber, bold: true});
  txt(s, '• Challenge embeds HMAC(policyDigest || holderKeyHash).\n• Attacker with copied token + own key fails context or ECDSA proof.\n• Gateway rejects 403 ACCESS_DENIED BEFORE calling Redis claim.lua.\n• Original owner redeems intact token afterward (+1 spend / +1 origin).', 80, 456, 524, 180, {size: 18, color: C.white});

  box(s, 652, 402, 572, 250, {fill: C.cardAlt, line: C.cyan});
  txt(s, 'RETRY, REPLAY & FAILURE SEMANTICS', 676, 422, 524, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, '• Replay within 30s nonce returns 403 ALREADY_SPENT (+0/+0).\n• Exact issuance retry recovers IssueResponse without double debit.\n• Post-dispatch uncertainty strands token: no automatic refunds.\n• Auth cookies never sent to issuer.localhost or gateway.localhost.', 676, 456, 524, 180, {size: 18, color: C.white});
}

// SLIDE 4 — Architecture & Trust Boundary
{
  const s = addChrome(
    4, TOTAL,
    'Architecture & Trust Boundaries',
    'Single-Host Containers, Key Isolation & Cohosted Supervisor',
    'Shows actual OS process and socket boundaries rather than idealized separate-host boxes.',
    'Cue [1:30-1:50]: Point out the real boundaries: tls terminates TLS 1.3 and sees HTTP, app handles auth and isolated origin, managed cohosts issuer+gateway in tokenforge-admin, and F03 proxy/witness do not decrypt TLS.'
  );
  const imgBytes = await readFile(archPng);
  s.images.add({
    blob: new Uint8Array(imgBytes),
    contentType: 'image/png',
    position: {left: 56, top: 148, width: 1168, height: 520},
    fit: 'contain',
    geometry: 'rect',
    alt: 'TokenForge single-host architecture and process trust boundaries'
  });
}

// SLIDE 5 — Live Sequence + Recorded F02/F03 Evidence
{
  const s = addChrome(
    5, TOTAL,
    'Demonstration & Adversarial Evidence',
    'Live Chromium Flow + Verified F02 Theft & F03 Proxy Proof',
    'One provisioned fixture runs on 8443 live; F02/F03 isolated 8443 fixtures are shown from verified receipts.',
    'Cue [1:50-3:45]: Execute live Window 1 (acquire 5, read, exhaust, reload, logout) and Window 2 (client-2 access), then show the F02 judge-99234b0f25d2 and F03 egress-747e2afd4ba5 verified proofs clearly labelled as recorded fixtures.'
  );

  box(s, 56, 160, 570, 492, {fill: C.card, line: C.emerald});
  txt(s, 'LIVE NOW ON PORT 8443 (CHROMIUM · REPLACEMENT BUILD)', 80, 182, 522, 24, {size: 14, color: C.emerald, bold: true});
  txt(s, '1. Client 1 signs in off-screen; clicks Get allowance → 5 tokens.\n\n2. Reads protected brief → delivers over TLS 1.3 (balance 4).\n\n3. Consumes remaining 4 → exhausted (0); re-acquire denied.\n\n4. Reload drops tab wallet & keeps quota 0 (no refill).\n\n5. Confirmed Sign out (F01 UI fix) + Client 2 succeeds.\n\n6. Optional private metrics / stop fence (deploy.mjs stop).', 80, 220, 522, 340, {size: 18, color: C.white});
  box(s, 80, 578, 522, 54, {fill: '#113428', line: C.emerald});
  txt(s, 'Activated pre-timer with 60s clock check + preflight.mjs ready.', 96, 594, 490, 24, {size: 16, color: C.emerald, bold: true});

  box(s, 654, 160, 570, 236, {fill: C.card, line: C.amber});
  txt(s, 'RECORDED F02 · THEFT, REPLAY & RACE (judge-99234b0f25d2)', 678, 180, 522, 24, {size: 14, color: C.amber, bold: true});
  txt(s, '• Thief wrong-key & holder-substitution: 403 ACCESS_DENIED (0/0 spends).\n• Owner redeems intact token: 200 OK (+1 origin / +1 Redis spend).\n• Immediate replay (within 30s nonce): 403 ALREADY_SPENT (+0/+0).\n• 20-way copied-proof race: 1 accepted, 14 replay, 5 busy (+1/+1 total).', 678, 214, 522, 168, {size: 18, color: C.white});

  box(s, 654, 416, 570, 236, {fill: C.card, line: C.cyan});
  txt(s, 'RECORDED F03 · SHARED EGRESS PROXY (egress-747e2afd4ba5)', 678, 436, 522, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, '• Isolated Node TS SDK clients -> CONNECT proxy -> TCP witness -> TLS.\n• Direct bypass blocked; pause blocks both; proxy/witness do not decrypt TLS.\n• Client A exhausts 5/5; fresh client-1-alias refused (403).\n• Client B delivers via same proxy (6/6, 53 witness conns, 0 anon cookies).', 678, 470, 522, 168, {size: 18, color: C.white});
}

// SLIDE 6 — Scoped F05 Results & Verification
{
  const s = addChrome(
    6, TOTAL,
    'Evaluated Performance & Verification',
    'F05 Native-Browser Timings & Multi-Layer Check Totals',
    'Measured in Chromium 158.0.8127.108 over non-keepalive TLS 1.3 and persistent WSL ext4 SQLite (3ccf1062910a).',
    'Cue [3:45-4:20]: Present the F05 native browser UI+protocol numbers honestly with sample sizes and storage caveats. Keep Part 12 UDS/Node-TLS numbers in backup Slide 9 so populations are never pooled.'
  );

  // Clean metric cards (explicit geometry, large readable numbers)
  box(s, 56, 164, 570, 210, {fill: C.card, line: C.cyan});
  txt(s, 'FRESH 5-TOKEN ACQUISITION (#acquire, n = 5 PRINCIPALS)', 80, 184, 522, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, '476.70 ms', 80, 216, 300, 62, {size: 48, color: C.white, bold: true});
  txt(s, 'Median UI + Protocol\n(5 / 5 completed)', 378, 224, 220, 54, {size: 18, color: C.emerald, bold: true});
  txt(s, 'First sample (P1): 642.30 ms  ·  Min: 328.00 ms  ·  Max: 642.30 ms\nIncludes 5× P-256 keygen, 5× prepare, blindings, /app/admit, issue, 5× verify.', 80, 294, 522, 64, {size: 16, color: C.muted});

  box(s, 654, 164, 570, 210, {fill: C.card, line: C.emerald});
  txt(s, 'DELIVERED RESOURCE ACCESS (#read, n = 25 NESTED IN 5 WALLETS)', 678, 184, 522, 24, {size: 14, color: C.emerald, bold: true});
  txt(s, '53.20 ms', 678, 216, 300, 62, {size: 48, color: C.white, bold: true});
  txt(s, 'Median UI + Protocol\n(25 / 25 reconciled)', 976, 224, 220, 54, {size: 18, color: C.emerald, bold: true});
  txt(s, 'Min: 38.00 ms  ·  Max: 74.00 ms  ·  Origin/Redis spends: 0 → 25\nExcludes pre-load /app/config & login; no p95/p99 or SLO claimed at n=5/25.', 678, 294, 522, 64, {size: 16, color: C.muted});

  const checks = [
    ['49 + 139', 'Core Tests', '49 Rust workspace tests &\n139 TS contract checks PASS'],
    ['20,196', 'Parser Corpus', 'Rust/TS parser differential\n& 262 Wycheproof vectors PASS'],
    ['0 / 24', 'Sink Canaries', 'F04 canary scan across logs,\nNginx, Redis & SQLite PASS'],
    ['215 / 0', 'No-Reuse TLS', 'Nginx keepalive=0, 0 anon creds,\nWSL virtual disk sync ≠ SSD proof']
  ];
  checks.forEach(([num, label, desc], i) => {
    const x = 56 + i * 298;
    box(s, x, 404, 274, 236, {fill: C.cardAlt, line: C.border});
    txt(s, num, x + 20, 426, 234, 48, {size: 34, color: C.cyan, bold: true});
    txt(s, label, x + 20, 482, 234, 30, {size: 20, color: C.white, bold: true});
    txt(s, desc, x + 20, 522, 234, 96, {size: 16, color: C.muted});
  });
}

// SLIDE 7 — Contributions & Honest Limits
{
  const s = addChrome(
    7, TOTAL,
    'Contribution & Operating Boundaries',
    'Evaluated Composition Without Overstating Claims',
    'Clear distinction between verified engineering guarantees and single-host operational tradeoffs.',
    'Cue [4:20-4:45]: State the defensible contribution (end-to-end verified composition) and explicitly disclose edge visibility, lost-wallet reload, cohosting, and finite caps.'
  );

  box(s, 56, 166, 570, 480, {fill: C.card, line: C.emerald});
  txt(s, 'DELIVERED & VERIFIED CONTRIBUTION', 80, 190, 522, 24, {size: 14, color: C.emerald, bold: true});
  txt(s, '• Standard RFC 9578 Type 2 bytes preserved; application holder binding layered via contract TF-HOLDER-2.0.0.\n\n• Proof-before-spend gateway prevents copied unused tokens from consuming owner quota.\n\n• Stable principal admission resists reload & alias quota resets across shared-egress fixtures.\n\n• Exact issuance retry & fail-closed lease fencing protect against double allocation and authority split-brain.', 80, 230, 522, 396, {size: 20, color: C.white});

  box(s, 654, 166, 570, 480, {fill: C.card, line: C.amber});
  txt(s, 'EXPLICIT NON-CLAIMS & LIMITS', 678, 190, 522, 24, {size: 14, color: C.amber, bold: true});
  txt(s, '• No novel cryptography, formal unlinkability, hardware attestation, or public anti-Sybil enrollment.\n\n• Privacy relies on trusted single-host edge/operator: Nginx decrypts TLS, app forwards envelopes, managed cohosts issuer+gateway.\n  (F03 proxy/witness relay encrypted TLS without decrypting.)\n\n• Reload drops volatile tab wallet without refund; post-dispatch uncertainty strands tokens.\n\n• Single-host only: no HA/Redis failover; no auto-pruning past 10k grants / 256 gens; WSL virtual disk ≠ physical SSD test.', 678, 230, 522, 396, {size: 18, color: C.muted});
}

// SLIDE 8 — Close & Artifacts
{
  const s = addChrome(
    8, TOTAL,
    'Summary & Submission Artifacts',
    'Ready for Evaluation · Offline Bundle & Verification Map',
    'All PS-024 requirements mapped to reproducible evidence, runbooks, and explicit human rehearsal status.',
    'Cue [4:45-5:00]: Close cleanly, stop/fence live deployment, and leave ~1 minute for Q&A or Backup Slides 9–10.'
  );

  const cards = [
    ['Offline Runtime Freeze', 'Replacement 3-image Docker archive + signed local manifest; preserved 9c8a6f3 fallback bundle retained separately.', C.cyan],
    ['Judge & Presenter Kit', 'Finals deck/PDF, 5-min speech, FINALS_PRESENTER_RUNBOOK.md, and labelled 60-90s MP4 fallback recording.', C.emerald],
    ['PS-024 Evidence Packet', 'REQUIREMENTS_EVIDENCE.md, PRIVACY_THREAT_MODEL.md (24-canary sink check), INTEGRATION.md, & DEPLOYED_TIMING_RESULTS.md.', C.amber],
    ['Human Verification Gate', 'Automated technical suite PASS; Krish to confirm official slot time and run 2 live human rehearsals + venue offline check.', C.white]
  ];
  cards.forEach(([title, body, col], i) => {
    const colIdx = i % 2;
    const rowIdx = Math.floor(i / 2);
    const x = 56 + colIdx * 598;
    const y = 168 + rowIdx * 206;
    box(s, x, y, 570, 182, {fill: C.card, line: col});
    txt(s, title, x + 24, y + 20, 522, 32, {size: 22, color: col, bold: true});
    txt(s, body, x + 24, y + 62, 522, 102, {size: 18, color: C.white});
  });

  txt(s, 'Thank you — Questions?  (Backup Slides 9–10: Part 12 Benchmarks & Privacy Matrix)', 56, 608, 1168, 36, {size: 22, color: C.cyan, bold: true, align: 'center'});
}

// BACKUP SLIDE 9 — Scoped Part 12 Benchmarks
{
  const s = addChrome(
    9, TOTAL,
    'Backup · Scoped Reference Benchmarks',
    'Part 12 UDS Load & Matched Node-TLS Reference (Separate)',
    'Retained pre-F01 benchmark fixtures on tmpfs SQLite; never pooled with F05 browser timings or claimed as a pure language speedup.',
    'Backup slide for judge technical questions on throughput, concurrency, and matched TS reference comparisons.'
  );

  box(s, 56, 166, 570, 476, {fill: C.card, line: C.cyan});
  txt(s, 'RUST UDS + HOSTILE WORKLOAD (benchmark-40d6422d9c51)', 80, 188, 522, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, '• Direct HTTP/1.1 over Unix sockets (no TLS, synthetic tmpfs SQLite).\n• c=1 (20/s): 5,000 / 5,000 delivered · p50 12.64 ms · p95 17.03 ms.\n• c=8 (80/s): 5,000 / 5,000 delivered · p50 8.07 ms · p95 12.13 ms.\n• Hostile 2-min + drain: 240 / 240 honest delivered, 480 / 480 invalid proofs ACCESS_DENIED, pools drained.\n• Total: 10,000 / 10,000 load deliveries reconciled to Redis & origin.', 80, 232, 522, 380, {size: 18, color: C.white});

  box(s, 654, 166, 570, 476, {fill: C.card, line: C.amber});
  txt(s, 'MATCHED NODE-TLS COMPARISON (paired-250b325c0bee)', 678, 188, 522, 24, {size: 14, color: C.amber, bold: true});
  txt(s, '• Both lanes verified TLS 1.3 (5 alternating pairs; source c9a49e7b).\n• Completion: 250 / 250 delivered in BOTH TS reference & Rust product.\n• Fresh 5-token issuance HTTP (p50/p95): Rust 20.91 / 38.81 ms vs TS 1511.28 / 2061.90 ms.\n• Access c=1 (p50/p95): Rust 24.00 / 36.85 ms vs TS 33.42 / 66.74 ms.\n• Access c=8 (p50/p95): Rust 16.73 / 24.39 ms vs TS 22.01 / 44.65 ms.\n• Scope caveat: TS uses volatile issuance; Rust uses tmpfs SQLite WAL/FULL. Measures implementations, not language speedup alone.', 678, 232, 522, 380, {size: 18, color: C.muted});
}

// BACKUP SLIDE 10 — Metadata & Retention Matrix
{
  const s = addChrome(
    10, TOTAL,
    'Backup · Privacy & Metadata Retention',
    'Component Metadata & Retention Inventory',
    'Verified against PRIVACY_THREAT_MODEL.md, config, and 24-canary F04 sink checks (integration-sinks-865bc2c57b03).',
    'Backup slide for judge questions on retained metadata, unlinkability assumptions, and canary verification.'
  );

  const rows = [
    ['example-app (app)', 'Access-code hashes (RO), session/CSRF maps, transient decrypted /v2/holder/* RAM', 'Sees authenticated principal & request envelopes; zero persistent issuance/token DB'],
    ['Issuer SQLite (ledger)', 'Epochs, principals, grants, allocations, blinded requests/responses (0700/0600)', 'Never stores plaintext vouchers or finalized tokens; NO auto-pruning (10k grants cap)'],
    ['Browser Tab (SDK)', 'Nonextractable P-256 keys, pending state, finalized 354B tokens in JS heap only', 'Zero localStorage/sessionStorage/IndexedDB; reload drops wallet; XSS can call sign'],
    ['Gateway & Redis', 'context.key & nonce.key (0600); memory-only Redis guard + opaque spend_id ("1")', 'save "" / noeviction (32 MiB); spends expire PXAT window_end+30s; metrics aggregate only'],
    ['Nginx (tls) vs F03 Proxy', 'Nginx terminates TLS 1.3 (sees decrypted HTTP; access_log off, tls:ro key only)', 'F03 CONNECT proxy & TCP witness relay encrypted TLS stream without decrypting'],
    ['Operator & Evidence', 'Private access-codes.json in operator volume; sanitized JSON/HTML receipts', 'F04 24-canary scan: 0 canary hits across logs, Nginx, metrics, Redis & quiescent SQLite']
  ];

  rows.forEach(([comp, what, bound], i) => {
    const y = 160 + i * 84;
    box(s, 56, y, 1168, 74, {fill: i % 2 === 0 ? C.card : C.cardAlt, line: C.border});
    txt(s, comp, 74, y + 14, 230, 48, {size: 16, color: C.cyan, bold: true});
    txt(s, what, 316, y + 12, 440, 52, {size: 16, color: C.white});
    txt(s, bound, 774, y + 12, 434, 52, {size: 16, color: C.muted});
  });
}

await mkdir(buildTmp, {recursive: true});
await rm(outPptx, {force: true});
await rm(outPdf, {force: true});
await rm(resolve(buildTmp, 'validation.json'), {force: true});
const candidate = resolve(buildTmp, 'candidate.pptx');
await (await PresentationFile.exportPptx(pres)).save(candidate);
console.log('SAVED_CANDIDATE', candidate);

const validation = await finalizePresentation({
  workspaceDir: resolve(repoRoot, 'product'),
  candidatePath: candidate,
  finalPath: outPptx,
  pythonExecutable: pythonExe,
  integrityValidatorPath: skillDir + '/container_tools/inspect_presentation_package_integrity.py',
  layoutValidatorPath: skillDir + '/container_tools/inspect_presentation_layout_geometry.py',
  layoutArgs: ['--expected-slide-size-emu', '12192000,6858000', '--validate-bullet-geometry'],
  explicitTotalSlideCount: TOTAL,
  requiredNativeTableOwnerSlides: [],
  requiredNativeChartOwnerSlides: [],
  fontPolicy: {basis: 'design', families: ['Arial']},
  verifyArtifactToolImport: true,
  receiptPath: resolve(buildTmp, 'validation.json')
});
console.log('VALIDATED_PPTX', JSON.stringify(validation));

// Export crisp native vector PDF via installed Microsoft PowerPoint COM (ppSaveAsPDF = 32).
const psScript = `
$ppt = New-Object -ComObject PowerPoint.Application
try {
  $p = $ppt.Presentations.Open('${outPptx.replace(/'/g, "''")}', [Microsoft.Office.Core.MsoTriState]::msoTrue, [Microsoft.Office.Core.MsoTriState]::msoFalse, [Microsoft.Office.Core.MsoTriState]::msoFalse)
  try {
    $p.SaveAs('${outPdf.replace(/'/g, "''")}', 32)
  } finally {
    $p.Close()
  }
} finally {
  $ppt.Quit()
}
`;
await exec('powershell', ['-NoProfile', '-Command', psScript], {timeout: 60000});
assert.ok(existsSync(outPdf), 'PDF export failed');
console.log('EXPORTED_PDF', outPdf);

await rm(pdfPagesDir, {recursive: true, force: true});
await mkdir(pdfPagesDir, {recursive: true});
await exec(pdftoppmExe, ['-png', '-r', '130', outPdf, resolve(pdfPagesDir, 'page')], {timeout: 60000});
console.log('RENDERED_PDF_PAGES', pdfPagesDir);
