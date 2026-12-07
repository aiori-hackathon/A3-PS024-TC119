import { publicVerif, TokenChallenge } from '@cloudflare/privacypass-ts';
import * as contract from '../src/protocol.ts';
import type { Policy, IssueRequest, ProofContext } from '../src/models.ts';

const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], value => parseInt(value, 16));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

declare global {
  interface Window {
    signForFeasibility: (request: string) => Promise<string>;
    browserFeasibility: (spkiHex: string) => Promise<Record<string, unknown>>;
    contractFeasibility: (fixture: string) => Promise<Record<string, string>>;
  }
}

window.contractFeasibility = async text => {
  const f=JSON.parse(text) as {messages:{Policy:Policy;IssueRequest:IssueRequest;ProofContext:ProofContext};now_ms:number;test_context_key_hex:string;test_nonce_key_hex:string};
  const {Policy:p,IssueRequest:issue,ProofContext:proof}=f.messages;
  await contract.validateIssue(issue,p);
  await contract.checkMac(unhex(f.test_nonce_key_hex),contract.nonceInput(proof.nonce.body),proof.nonce.mac);
  await contract.checkHolderContext(proof,p,unhex(f.test_context_key_hex));
  return {policyDigest:await contract.policyDigest(p),batchDigest:await contract.batchDigest(p,issue.blinded_requests_b64url),
    operationDigest:await contract.operationDigest(issue,p),proofHex:hex(await contract.proofInput(proof,p,f.now_ms)),spendId:await contract.spendId(proof,p)};
};

// Test-only entry point. This is not the product SDK, wallet or holder transcript.
window.browserFeasibility = async (spkiHex: string) => {
  const spki = unhex(spkiHex);
  const client = new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
  const challenge = new TokenChallenge(2, 'issuer.example', crypto.getRandomValues(new Uint8Array(32)), ['origin.example']);
  const request = await client.createTokenRequest(challenge, spki);
  const response = unhex(await window.signForFeasibility(hex(request.serialize())));
  const badResponse = response.slice(); badResponse[badResponse.length - 1] ^= 1;
  let modifiedResponseRefused = false;
  try { await client.finalize(publicVerif.TokenResponse.deserialize(badResponse)); } catch { modifiedResponseRefused = true; }
  const token = await client.finalize(publicVerif.TokenResponse.deserialize(response));
  const issuer = await crypto.subtle.importKey('spki', Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(spki)), {name:'RSA-PSS',hash:'SHA-384'}, false, ['verify']);
  const tokenVerified = await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token, issuer);
  let secondFinalizeRefused = false;
  try { await client.finalize(publicVerif.TokenResponse.deserialize(response)); } catch { secondFinalizeRefused = true; }

  const holder = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, false, ['sign','verify']);
  const other = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, false, ['sign','verify']);
  const holderSpki = new Uint8Array(await crypto.subtle.exportKey('spki', holder.publicKey));
  const otherSpki = new Uint8Array(await crypto.subtle.exportKey('spki', other.publicKey));
  let privateExportRefused = false;
  try { await crypto.subtle.exportKey('pkcs8', holder.privateKey); } catch { privateExportRefused = true; }
  const message = new TextEncoder().encode('TokenForge feasibility: browser P1363; not a production proof');
  const signature = new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'}, holder.privateKey, message));
  const holderVerified = await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'}, holder.publicKey, signature, message);
  return {
    secureContext: isSecureContext, tokenVerified, secondFinalizeRefused, modifiedResponseRefused,
    requestBytes: request.serialize().length, responseBytes: response.length, tokenBytes: token.serialize().length,
    token:hex(token.serialize()), challengeDigest:hex(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(challenge.serialize())))),
    holderSpki:hex(holderSpki), message:hex(message), signature:hex(signature),
    privateExportRefused, distinctKeys:hex(holderSpki) !== hex(otherSpki), holderVerified,
  };
};
