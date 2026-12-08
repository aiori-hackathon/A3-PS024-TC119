import{execFileSync}from'node:child_process';import{readFile}from'node:fs/promises';import{createHash}from'node:crypto';import{fileURLToPath}from'node:url';
const repo=fileURLToPath(new URL('../../',import.meta.url));
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function fileHash(path){return sha(await readFile(path));}
export async function rustSourceHash(){
 const paths=execFileSync('rg',['--files','product/rust','product/contracts','product/fixtures'],{cwd:repo,encoding:'utf8',maxBuffer:1048576}).trim().split(/\r?\n/).sort();
 const hashes=[];for(const path of paths)if(/\.(rs|toml|lock|lua|json)$/.test(path))hashes.push([path.replaceAll('\\','/'),await fileHash(new URL('../../'+path.replaceAll('\\','/'),import.meta.url))]);
 return sha(JSON.stringify(hashes));
}
export async function binaryHashes(){return{admin:await fileHash(new URL('../rust/target/release/tokenforge-admin',import.meta.url)),harness:await fileHash(new URL('../rust/target/release/examples/lifecycle-harness',import.meta.url)),crypto:await fileHash(new URL('../rust/target/release/examples/benchmark-crypto',import.meta.url))};}
