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
  txt(s, 'Five clients. One shared proxy. Two Rust gateways.', 56, 368, 1080, 44, {size: 22, color: C.muted});

  box(s, 56, 468, 1168, 168, {fill: C.card, line: C.border});
  txt(s, 'PRESENTER & DEVELOPER', 82, 488, 360, 24, {size: 14, color: C.cyan, bold: true});
  txt(s, 'Krish Sonpal\nPDEU · Sole Finals Presenter', 82, 522, 380, 76, {size: 24, color: C.white, bold: true});

  txt(s, 'FACULTY GUIDE', 500, 488, 280, 24, {size: 14, color: C.amber, bold: true});
  txt(s, 'Dr. Kaushal Shah\nAssistant Professor, CSE', 500, 522, 320, 76, {size: 22, color: C.white, bold: true});

  txt(s, 'REGIONAL CONTRIBUTOR', 850, 488, 340, 24, {size: 14, color: C.muted, bold: true});
  txt(s, 'Regional implementation:\nMihir Goswami', 850, 522, 350, 76, {size: 18, color: C.muted});

  txt(s, '01 / 10', 1100, 678, 124, 24, {size: 14, color: C.muted, align: 'right'});
  s.speakerNotes.text = 'Cue [0:00-0:20]: Introduce TokenForge (A3-PS024-TC119, PDEU), Krish Sonpal presenting (target ~5 min inside assumed 6-min slot; confirm with organizers), Dr. Kaushal Shah as faculty guide, and acknowledge historical regional contributions by Mihir Goswami.';
}

const evidence = JSON.parse(await readFile(resolve(here, 'topology-evidence.json'), 'utf8'));
assert.equal(evidence.automated_state, 'PASS');
assert.match(evidence.source_commit, /^[a-f0-9]{40}$/);
function panels(n, section, title, subtitle, leftTitle, left, rightTitle, right) {
 const s=addChrome(n,TOTAL,section,title,subtitle,'Explain the concrete behavior and distinguish live results from source-bound recorded evidence.');
 box(s,56,166,570,480,{line:C.emerald});box(s,654,166,570,480,{line:C.cyan});
 txt(s,leftTitle,80,188,522,40,{size:22,color:C.emerald,bold:true});txt(s,left,80,246,522,370,{size:20});
 txt(s,rightTitle,678,188,522,40,{size:22,color:C.cyan,bold:true});txt(s,right,678,246,522,370,{size:20,color:C.muted});return s;
}
panels(2,"Problem","One shared IP is not one person","PS-024 asks for an integrated Privacy Pass issuer, client and verification gateway.","What goes wrong","A busy user shares a college, office or VPN exit with genuine users.\n\nAn IP-wide limit can block everyone. A login cookie on every resource request also exposes account activity.\n\nWe need admission limits without using the shared IP as the user identity.","Our approach","Admit a stable principal once for a bounded allowance.\n\nBlind-issue standard Type 2 tokens. Redeem without account cookies.\n\nRequire holder proof before one atomic shared replay claim.\n\nShow A exhausted while B-E still receive the resource.");
panels(3,"Protocol flow","Standard Type 2 + per-token holder proof","RFC 9578 token bytes stay standard; TF-HOLDER-2.0.0 adds application context and proof.","Issuance","1. App authenticates the client and registers its bounded grant.\n\n2. Client generates a fresh P-256 key per token and blinds the Type 2 inputs.\n\n3. Rust issuer reserves quota, signs the batch and persists the complete response.\n\n4. Client unblinds and keeps keys/tokens in its container wallet.","Redemption","1. Client obtains a fresh server nonce.\n\n2. Its holder key signs the intended request context, token and nonce.\n\n3. Gateway verifies context, RSA token and holder proof BEFORE the Redis claim.\n\n4. One shared claim wins, then the gateway forwards to the isolated resource. No automatic refund after dispatch.");
{
 const s=addChrome(4,TOTAL,'Architecture','Five clients - shared proxy - two gateways','Separate issuer, admission, resource, Redis and coordinator containers; same-host private sockets.','Point out the actual process boundaries. Redis is a gateway dependency, not a hop carrying resource content.');
 s.images.add({blob:new Uint8Array(await readFile(archPng)),contentType:'image/png',position:{left:56,top:148,width:1168,height:520},fit:'contain',geometry:'rect',alt:'Five client containers and shared proxy with separate issuer, two gateways, Redis, resource and coordinator'});
}
panels(5,"Working demonstration","One window, five real SDK containers","The browser is the operator panel; cryptographic requests run inside the selected client container.","Live sequence","1. Start and warm services before the timed slot.\n\n2. A gets five tokens; request six accesses. Five deliver; the empty wallet sends no sixth redemption.\n\n3. A cannot obtain another allocation; its alias cannot refill it.\n\n4. B-E still get resources through the same proxy.\n\n5. Refresh and repeat: same wallets and service generation.","Separate verified evidence","Holder validation: invalid proof leaves the owner's token usable.\n\nCross-gateway nonce/redemption and single shared spend are checked independently.\n\nIssuer-only restart can recover the exact retained response while A/B/coordinator/Redis remain continuous.\n\nStop requires observed fencing. Closure is terminal; two gateways are not an HA claim.");
panels(6,'Evidence','Current topology: observed, not inferred','Prepared-laptop evidence tied to source, image identities and independent origin observations.',
 'Current automated record',
 'Source freeze: '+evidence.source_commit.slice(0,12)+'\n\n'+evidence.ui_checks+' UI/container checks; '+evidence.native_checks+' native HTTPS/auth/CORS checks.\n\n'+evidence.sink_checks+' finite metadata inventory checks.\n\nFinal live origin arrivals / handling / spends: '+evidence.origin_arrivals+' / '+evidence.resources_served+' / '+evidence.spends+'.',
 'How to inspect the result',
 'Inspect live actor wallets, the common exit and independent origin/spend counters.\n\nNative Chrome checks cover TLS, authentication and CORS boundaries.\n\nRecorded component tests cover shared spend, holder validation and exact issuer-response recovery.\n\nSource and image hashes pin the running system to the trusted offline kit.');

panels(7,"Contribution","A complete, inspectable integration","Engineering contribution: protocol-preserving composition, holder binding and explicit recovery boundaries.","What we built","Fresh per-token holder keys and proof-before-spend verification.\n\nPrincipal/window quota survives aliases and same-window key rotation.\n\nExact issuance response recovery avoids a second allocation.\n\nFixed-member A/B authority, shared replay and observed resource fencing.\n\nSingle-screen control over the real shared-proxy topology.","Honest operating boundaries","Application holder profile, not an IETF-standard sender-constrained token or new cryptographic primitive.\n\nTrusted single-host operator; TLS ingress sees decrypted HTTP.\n\nNo unique-human enrollment, traffic-analysis resistance, Redis failover or rolling gateway replacement.\n\nWallet loss and post-dispatch uncertainty do not earn refunds. Scheduling stalls can close safety leases.");
panels(8,"Delivery","Ready to rehearse from a trusted offline kit","Prebuilt images and client code; startup uses no compiler, npm install, registry or cloud service.","What to bring","Five frozen images with source and image identities.\n\nSingle-window controller, operational runbook and strict integrity verifier.\n\nThis editable deck, PDF, architecture image, speech and recorded checkpoint walkthrough.\n\nEarlier compact and regional artifacts remain historical fallbacks.","Before the final slot","Import the trusted archive and warm the services.\n\nCheck enough time remains in the actual allowance window.\n\nKeep the runbook and labelled fallback available. Record timed rehearsals and the physical offline check in the delivery checklist.\n\nClose with explicit Stop.\n\nThank you - questions?");
panels(9,"Backup - performance","Historical measurements keep their scope","No historical result is relabelled as current five-client topology latency. T07 is the next measured decision.","Matched implementation reference","Earlier paired TLS 1.3 campaign: both lanes delivered 250/250 requests.\n\nAccess c=1 p50: Rust 24.00 ms; TypeScript reference 33.42 ms.\n\nFresh five-token issuance HTTP p50: Rust 20.91 ms; TypeScript reference 1511.28 ms.\n\nDifferent persistence details remain disclosed. This is not a pure language-causation result.","Browser and current topology","Earlier native browser sample: access median 53.20 ms, n=25 nested in five wallets.\n\nThose measurements used the compact deployment and their original freeze.\n\nCurrent topology acceptance proves behavior and counts, not a new latency SLO.\n\nT07 measures marginal issuer recovery-persistence cost before changing durability.");
panels(10,"Backup - privacy","What each component can observe","Separating containers limits access; it does not hide transport addresses or remove trust assumptions.","Admission and stored state","App: access-code hashes, sessions, CSRF and transient admission envelopes.\n\nIssuer: stable principal/window allocation, blinded requests and retained complete responses in SQLite.\n\nClient: holder keys, pending issuance and token wallet in process memory. Panel refresh preserves that actor; actor loss does not.","Redemption and control","Proxy: client peers, CONNECT authority, sizes and timing; no TLS decryption.\n\nIngress: decrypted HTTP. Gateways: anonymous token/proof; no admission principal.\n\nRedis: shared guards and opaque spends.\n\nPrivate RPC logging disabled; aggregate service logs bounded. Metadata audit is finite and explicitly scoped.");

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
