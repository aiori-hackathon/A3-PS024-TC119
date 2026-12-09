// TEST ONLY. A fresh disposable Chromium profile, never Windows/user trust.
// Chromium v1 schema/protobuf; refuse other versions rather than bypass TLS.
// https://chromium.googlesource.com/chromium/src/+/refs/tags/143.0.7491.0/components/server_certificate_database/server_certificate_database.cc
// https://chromium.googlesource.com/chromium/src/+/refs/tags/135.0.7044.0/components/server_certificate_database/server_certificate_database.proto
import assert from'node:assert/strict';import{DatabaseSync}from'node:sqlite';
import{realpath,lstat}from'node:fs/promises';import{resolve,join,sep}from'node:path';import{fileURLToPath}from'node:url';import{X509Certificate,createHash}from'node:crypto';
export async function profileTrust(profile,ca,action){
 const runtime=await realpath(fileURLToPath(new URL('../.runtime/',import.meta.url))),actual=await realpath(profile);
 const relative=actual.slice(runtime.length+1).split(sep);
 assert.ok(actual.toLowerCase().startsWith((runtime+sep).toLowerCase())&&relative.length===2&&/^tokenforge-check-[a-f0-9]{12}$/.test(relative[0])&&relative[1]==='browser-profile','fresh test profile required');
 const path=resolve(profile,'Default','ServerCertificate'),entry=await lstat(path);assert.ok(entry.isFile()&&!entry.isSymbolicLink());
 assert.equal((await realpath(path)).toLowerCase(),join(actual,'Default','ServerCertificate').toLowerCase());
 const cert=new X509Certificate(ca);assert.equal(cert.ca,true,'CA certificate required');const fingerprint=createHash('sha256').update(cert.raw).digest('hex');
 const db=new DatabaseSync(path);try{
  const meta=Object.fromEntries(db.prepare('SELECT key,value FROM meta').all().map(r=>[r.key,r.value]));assert.equal(meta.version,'1');assert.equal(meta.last_compatible_version,'1');
  assert.deepEqual(db.prepare('PRAGMA table_info(certificates)').all().map(r=>[r.name,r.type]),[['sha256hash_hex','TEXT'],['der_cert','BLOB'],['trust_settings','BLOB']]);
  const n=Number(db.prepare('SELECT count(*) n FROM certificates').get().n);
  if(action==='add'){
   assert.equal(n,0,'test profile must have no existing certificates');
   // CertificateMetadata.trust(1) -> CertificateTrust.trust_type(1) = TRUSTED(3).
   db.prepare('INSERT INTO certificates(sha256hash_hex,der_cert,trust_settings) VALUES(?,?,?)').run(fingerprint,cert.raw,Buffer.from([0x0a,0x02,0x08,0x03]));
  }else if(action==='remove'){
   assert.equal(n,1);const row=db.prepare('SELECT der_cert,trust_settings FROM certificates WHERE sha256hash_hex=?').get(fingerprint);assert.ok(row&&Buffer.from(row.der_cert).equals(cert.raw));
   assert.equal(db.prepare('DELETE FROM certificates WHERE sha256hash_hex=?').run(fingerprint).changes,1);
  }else throw Error('unsupported profile trust action');
  return{scope:'disposable Chromium profile only',schema_version:1,ca_sha256:fingerprint,action};
 }finally{db.close();}
}
