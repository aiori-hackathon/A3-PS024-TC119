import{spawnSync}from'node:child_process';import{fileURLToPath}from'node:url';
const root=new URL('../',import.meta.url),context=process.platform==='win32'?['--context','desktop-linux']:[];
const result=spawnSync('docker',[...context,'run','--rm','--pull=never','--network=none','--read-only','--tmpfs','/tmp:rw,size=256m',
  '--mount',`type=bind,source=${fileURLToPath(new URL('rust',root))},target=/workspace`,
  '--mount',`type=bind,source=${fileURLToPath(new URL('contracts',root))},target=/contracts,readonly`,
  '--mount',`type=bind,source=${fileURLToPath(new URL('fixtures',root))},target=/fixtures,readonly`,
  '--mount','type=volume,source=tokenforge-product-cargo,target=/cargo','--env','CARGO_HOME=/cargo',
  '--env','CARGO_TARGET_DIR=/workspace/target/recovery','--workdir','/workspace','tokenforge-product-toolchain:rust-1.89.0','bash','-euc',
  'cargo fmt --all -- --check\ncargo clippy -p tokenforge-issuer --all-targets --features fault-injection --locked --offline -- -D warnings\ncargo build -p tokenforge-issuer --example fault-worker --example recovery-harness --features fault-injection --locked --offline'],{stdio:'inherit'});
if(result.error)console.error('Recovery build could not start');process.exit(result.status??1);
