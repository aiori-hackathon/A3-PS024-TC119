import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Dedicated synthetic test volume, never a product deployment state volume.
const context=process.platform==='win32' ? ['--context','desktop-linux'] : [];
const state=`/ledger-tests/run-${randomBytes(16).toString('hex')}`;
for(const mode of ['persist-create','persist-open']) {
  const result=spawnSync('docker',[
    ...context,'run','--rm','--pull=never','--network=none','--read-only',
    '--tmpfs','/tmp:rw,nosuid,size=256m',
    '--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace`,
    '--mount',`type=bind,source=${fileURLToPath(new URL('../contracts',import.meta.url))},target=/contracts,readonly`,
    '--mount',`type=bind,source=${fileURLToPath(new URL('../fixtures',import.meta.url))},target=/fixtures,readonly`,
    '--mount','type=volume,source=tokenforge-product-cargo,target=/cargo',
    '--mount','type=volume,source=tokenforge-ledger-checks,target=/ledger-tests',
    '--env','CARGO_HOME=/cargo','--env',`TOKENFORGE_LEDGER_TEST_PATH=${state}`,
    '--env',`TOKENFORGE_LEDGER_TEST_MODE=${mode}`,'--workdir','/workspace',
    'tokenforge-product-toolchain:rust-1.89.0','cargo','test','-p','tokenforge-issuer','--locked','--offline','--test','ledger',
    '--','--ignored','--exact','process_driver','--nocapture',
  ],{stdio:'inherit'});
  if(result.error) console.error(result.error.message);
  if(result.status!==0) process.exit(result.status??1);
}
console.log('Separate-container ledger persistence checks passed; synthetic run cleaned up.');
