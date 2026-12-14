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
process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES ??= 'C:/Users/krish/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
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
  txt(s, 'Five clients. One shared proxy. Two Rust gateways.', 56, 368, 1080, 44, {size: 22, color: C.muted});

  box(s, 56, 468, 1168, 168, {fill: C.card, line: C.border});
  txt(s, 'PRESENTER & DEVELOPER', 82, 488, 360, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, 'Krish Sonpal\nPDEU · Sole Finals Presenter', 82, 522, 380, 76, {size: 24, color: C.white, bold: true});

  txt(s, 'FACULTY GUIDE', 500, 488, 280, 24, {size: 14, color: C.amber, bold: true});
  txt(s, 'Dr. Kaushal Shah\nAssistant Professor, CSE', 500, 522, 320, 76, {size: 22, color: C.white, bold: true});

  txt(s, 'REGIONAL CONTRIBUTOR', 850, 488, 340, 24, {size: 14, color: C.muted, bold: true});
  txt(s, 'Regional implementation:\nMihir Goswami', 850, 522, 350, 76, {size: 18, color: C.muted});

  txt(s, '01 / 10', 1100, 678, 124, 24, {size: 14, color: C.muted, align: 'right'});
  s.speakerNotes.text = 'Cue [0:00-0:20]: Introduce TokenForge (A3-PS024-TC119, PDEU), Krish Sonpal presenting (roughly four-minute talk; confirm the official total slot), Dr. Kaushal Shah as faculty guide, and acknowledge historical regional contributions by Mihir Goswami.';
}


function panels(n, section, title, subtitle, leftTitle, left, rightTitle, right, notes='') {
 const s=addChrome(n,TOTAL,section,title,subtitle,notes);
 box(s,56,166,570,480,{line:C.emerald});box(s,654,166,570,480,{line:C.cyan});
 txt(s,leftTitle,80,190,522,42,{size:28,color:C.emerald,bold:true});txt(s,left,80,253,522,365,{size:24});
 txt(s,rightTitle,678,190,522,42,{size:28,color:C.cyan,bold:true});txt(s,right,678,253,522,365,{size:24,color:C.muted});return s;
}
panels(2,'The problem','One shared IP is not one person',
 'College networks, offices and VPNs put independent users behind one public address.',
 'IP-wide limiting','Client A uses the shared allowance.\n\nClient B is refused, even though B has made no earlier request.\n\nThe website sees one exit address for both clients.',
 'What should change','Limit the allowance of each admitted principal.\n\nKeep resource access separate from the account login.\n\nShow both outcomes using real clients behind a common proxy.',
 'Show IP baseline first: shared limit 5; A sends 5, B sends 1. Origin must remain at 5. The baseline has its own 300-second manual window; the finals quota uses 60 seconds. Do not call this a matched latency comparison. Sources: docs/demo and product/docs/FINALS_LIVE_DEMO.md.');
{
 const s=addChrome(3,TOTAL,'Architecture','Five clients. One exit. Separate Rust services.',
 'Primary deployment: 15 containers, controlled from one private browser window.',
 'Arrows show request routes and dependencies, not a single Redis content pipeline. Each named role is a separate container. Host controller is outside Docker. Source: product/scripts/five-client-runtime.mjs and product/docs/FINALS_LIVE_DEMO.md.');
 const node=(x,y,w,h,title,body,color=C.cyan)=>{box(s,x,y,w,h,{line:color});txt(s,title,x+14,y+14,w-28,32,{size:24,bold:true,color});txt(s,body,x+14,y+54,w-28,h-62,{size:20,color:C.muted});};
 node(56,177,205,195,'Clients A–E','5 containers\nTypeScript SDK\nPrivate wallets');
 node(301,177,190,195,'Shared proxy','CONNECT relay\nOne exit address\nEncrypted stream');
 node(531,177,183,195,'TLS ingress','Nginx routing\nTLS 1.3\nHTTP termination');
 node(754,177,209,195,'Gateways A / B','2 Rust containers\nVerify holder proof\nAtomic spend');
 node(1003,177,221,195,'Resource','Separate Rust origin\nNo public route\nArrival counters');
 for(const x of [266,496,719,968])txt(s,'→',x,248,30,40,{size:30,color:C.cyan});
 node(56,402,330,176,'App / admission','Rust service\nAuthenticates the principal\nPrivate voucher registration',C.emerald);
 node(416,402,420,176,'Issuer → separate issuer Redis','Rust blind signer + accounting store\nVoucher quota and retained response\nIndependent from replay Redis',C.emerald);
 node(866,402,358,176,'Shared replay Redis','One namespace for both gateways\nSingle spend + authority guards\nNo resource content',C.emerald);
 box(s,56,604,1168,47,{line:C.amber});txt(s,'Private coordinator: fixed membership • safety leases • explicit recovery',72,615,1136,28,{size:22,color:C.amber,align:'center'});
}
panels(4,'Admission and issuance','A voucher authorizes one token',
 'Three separate clocks: quota period, voucher deadline and token validity.',
 '1. Get vouchers','The app authenticates the principal.\n\nDefault: 5 individual vouchers per 60-second quota period.\n\nEach voucher has a 45-second exchange deadline.\n\nThe token wallet is still empty.',
 '2. Get tokens','Choose how many tokens to obtain.\n\nEach token consumes one voucher and gets a fresh holder key.\n\nClient obtains a gateway challenge, blinds the request, then finalizes the issuer response.\n\nToken validity: up to 10 minutes.',
 'Quota does not reset when a voucher expires. A new quota period starts automatically. Tokens can overlap later quota periods; issuance quota is not a strict same-window redemption cap. Token validity is capped by authorization-context end. Sources: product/docs/INDIVIDUAL_VOUCHERS.md; product/contracts/holder-v2.json. RFC 9578 defines Type 2 issuance, not this application voucher policy: https://www.rfc-editor.org/rfc/rfc9578.html');
panels(5,'Holder protection','Copied token bytes are not enough',
 'Standard Type 2 token encoding, plus our application holder-proof profile.',
 '3. Access resource','Gateway provides a fresh redemption nonce.\n\nThe holder signs the token, intended request and nonce.\n\nGateway checks the token and proof BEFORE claiming the spend.\n\nOnly then does it contact the origin.',
 'Live copied-token check','Client E owns the token and private key.\n\nClient D tries a copied token with an unrelated private key.\n\nD is refused: no spend, no origin arrival.\n\nE then redeems the same token.',
 'Demonstration uses a controlled public-material transfer through private trusted RPC; no holder private key is copied. It does not protect against complete client compromise or stolen private keys. Fresh per-token keys avoid an intentionally persistent holder identifier; no traffic-analysis resistance claim. Sources: product/docs/DEMO_CONTROLS.md; separate-client-holder-receipt.json.');
panels(6,'Replay protection','Two gateways. One token. One winner.',
 'Concurrent valid requests exercise the shared atomic spend decision.',
 'What is sent','The exact SAME token is sent to Gateway A and Gateway B.\n\nEach request gets its own redemption nonce and valid holder signature.\n\nDifferent nonces must never create another allowance.',
 'What must be observed','One request: resource delivered.\n\nOther request: ALREADY_SPENT.\n\nIndependent counters increase by:\n1 spend • 1 arrival • 1 resource.\n\nNo claim of exactly-once business processing after a crash.',
 'Distinguish the token nonce/challenge context from fresh redemption nonces. The holder-proof signatures differ because the redemption nonces differ; the spend identity is still the same token. Check actual independent deltas before PASS. Sources: product/docs/DEMO_CONTROLS.md; product/web/src/sdk.ts; separate-client-holder-receipt.json.');
panels(7,'Crash and recovery','Restart safely without forgetting spent tokens',
 'Issuer restart and loss of replay history are different failure cases.',
 'Issuer process restart','Keep the separate issuer store running.\n\nRestarted issuer verifies continuity and reattaches.\n\nQuota accounting and completed issuance responses remain available.\n\nStore uncertainty stops new issuance.',
 'Replay Redis history loss','Close the old authorization generation.\n\nExplicitly establish and synchronize a successor.\n\nKeep issuer quota accounting; invalidate old credentials.\n\nRetired wallet count stays visible; usable balance becomes zero.',
 'The new generation is not an automatic quota refill. Fresh nonce alone cannot revive old tokens. Redis restart/history loss is not transparent HA; single-host trust, sampled continuity and fail-closed limitations remain. Recovery preserves the absolute context horizon and quota schedule. Sources: product/docs/DEMO_CONTROLS.md; context-24h-retired-wallet-receipt.json; ISSUER_REDIS_DESIGN.md.');
panels(8,'Verification','Show the evidence behind each result',
 'Source-bound receipts complement the live screen; missing evidence is not a pass.',
 'Behavior checked','Individual voucher issuance and quota refusal.\n\nCopied-token refusal followed by owner delivery.\n\nSame-token race across both gateways.\n\nIssuer restart, generation recovery and retired-credential rejection.',
 'Evidence to inspect','Actual client responses and service events.\n\nIndependent origin / spend counters.\n\nVersioned JSON receipts with source and checksum references.\n\nHistorical benchmarks retain their original deployment scope.',
 'Recorded verification is not a certification of all future deployments. Individual voucher, holder and 24h recovery receipts are later than original batch-era Step 2–6 receipts; do not conflate them. Sources: product/docs/DEMO_FLOW_EVIDENCE_INDEX.md and FINALS_LIVE_DEMO.md.');
panels(9,'Contribution and impact','Fair access with inspectable security decisions',
 'A working Privacy Pass integration for services behind shared network addresses.',
 'Our engineering contribution','Per-token holder binding and proof-before-spend checks.\n\nShared atomic replay protection across separate gateways.\n\nQuota-preserving issuance retry and explicit recovery.\n\nRust services with a TypeScript client SDK.',
 'Where it helps','Colleges, offices, VPN exits and shared-access APIs.\n\nOne admitted client cannot consume another client’s allowance.\n\nResource requests omit account cookies.\n\nThank you — let’s see the live demo.',
 'Application profile TF-HOLDER-2.0.0, not a new blind-signature primitive or IETF-standard sender-constrained Privacy Pass token. Admission does not prove unique humanity. Two gateways do not imply HA. Sources: product/docs/PRIVACY_THREAT_MODEL.md; RFC 9576 https://www.rfc-editor.org/rfc/rfc9576.html');
panels(10,'Backup — operational choices','What is ready, and what remains bounded',
 'Keep this slide for questions rather than the main four-minute talk.',
 'Current implementation','Redis primary issuer store; separate replay Redis.\n\nSQLite remains an explicit alternative.\n\nPrebuilt, source-pinned offline images and client code.\n\nLoopback control; isolated resource and private lifecycle operations.',
 'Limits to explain clearly','Single-host trusted operator deployment.\n\nNo multi-issuer HA or transparent Redis failover claim.\n\nNo token refund after uncertain origin dispatch.\n\nStored-state loss retires authority rather than silently accepting forgotten spends.',
 'Redis was selected for the accepted shared-state architecture, not a claim it won every benchmark. SQLite durability and Redis history-loss tradeoffs remain documented. Existing latency reports are descriptive, source-bound, and do not prove pure language causation. Sources: product/docs/ISSUER_REDIS_BENCHMARK_RESULTS.md; ISSUER_STORAGE_FINAL_DECISION.md; PRIVACY_THREAT_MODEL.md.');

await mkdir(buildTmp, {recursive: true});
await rm(outPptx, {force: true});
await rm(outPdf, {force: true});
await rm(resolve(buildTmp, 'validation.json'), {force: true});
const candidate = resolve(buildTmp, 'candidate.pptx');
await (await PresentationFile.exportPptx(pres)).save(candidate);
await exec(pythonExe, ['-c', `
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as E
import sys
p=Path(sys.argv[1]).resolve(); allowed=Path(sys.argv[2]).resolve()
assert p.parent==allowed and allowed.name=='deck-build' and allowed.parent.name=='.runtime'
names={'cp':'http://schemas.openxmlformats.org/package/2006/metadata/core-properties','dc':'http://purl.org/dc/elements/1.1/','dcterms':'http://purl.org/dc/terms/','xsi':'http://www.w3.org/2001/XMLSchema-instance'}
for k,v in names.items(): E.register_namespace(k,v)
temp=p.with_name('candidate.metadata.pptx')
with ZipFile(p) as source, ZipFile(temp,'w') as target:
 for entry in source.infolist():
  data=source.read(entry.filename)
  if entry.filename=='docProps/core.xml':
   node=E.fromstring(data)
   for ns,key,value in [('dc','creator','Krish Sonpal'),('cp','lastModifiedBy','Krish Sonpal'),('dc','title','TokenForge Finals - Separate Five-Client Topology')]:
    child=node.find('{'+names[ns]+'}'+key)
    if child is None: child=E.SubElement(node,'{'+names[ns]+'}'+key)
    child.text=value
   data=E.tostring(node,encoding='utf-8',xml_declaration=True)
  target.writestr(entry,data)
temp.replace(p)
`, candidate, buildTmp], {timeout: 30000});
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

assert.equal(pdfPagesDir, resolve(repoRoot, 'product/.runtime/deck-build/pdf-pages'));
await rm(pdfPagesDir, {recursive: true, force: true});
await mkdir(pdfPagesDir, {recursive: true});
await exec(pdftoppmExe, ['-png', '-r', '130', outPdf, resolve(pdfPagesDir, 'page')], {timeout: 60000});
console.log('RENDERED_PDF_PAGES', pdfPagesDir);
