// TEST ONLY: run after issuer exit, on a readonly state mount; private tmpfs copy.
import {DatabaseSync} from 'node:sqlite';import {mkdir,copyFile,lstat} from 'node:fs/promises';
await mkdir('/tmp/t07-copy',{mode:0o700});
for(const suffix of ['', '-wal','-shm']){const source='/state/ledger.sqlite3'+suffix;
  try{const info=await lstat(source);if(!info.isFile()||info.size>16777216)throw Error('bounded ledger required');await copyFile(source,'/tmp/t07-copy/ledger.sqlite3'+suffix);}
  catch(error){if(error.code!=='ENOENT'||suffix==='')throw error;}}
const db=new DatabaseSync('/tmp/t07-copy/ledger.sqlite3',{readOnly:true});
const journal=db.prepare('PRAGMA journal_mode').get().journal_mode;
const count=sql=>db.prepare(sql).get().n;
const result={journal_mode:journal,writer_synchronous_policy:'FULL (2)',writer_policy_evidence:'frozen-source-storage-rs-enforced',
  grants:count('SELECT COUNT(*) AS n FROM grants'),allocated_tokens:count('SELECT COALESCE(SUM(allocated),0) AS n FROM allocations'),
  grant_tokens:count('SELECT COALESCE(SUM(count),0) AS n FROM grants'),completed_operations:count("SELECT COUNT(*) AS n FROM issuance_operations WHERE state='COMPLETED'"),
  reserved_operations:count("SELECT COUNT(*) AS n FROM issuance_operations WHERE state='RESERVED'"),
  allocation_rows:count('SELECT COUNT(*) AS n FROM allocations'),generation_rows:count('SELECT COUNT(*) AS n FROM generations')};
db.close();console.log(JSON.stringify(result));
