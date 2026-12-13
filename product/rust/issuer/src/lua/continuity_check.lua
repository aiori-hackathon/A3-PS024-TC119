-- Read-only coordinator continuity check for Step 3 runtime (never mutates store or advances write_seq)
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local exp_gen = ARGV[5]
local exp_pdigest = ARGV[6]
local exp_coord = ARGV[7]
local exp_members = ARGV[8]
local min_seq_s = ARGV[9]
local host_wall_s = ARGV[10]
local stage = ARGV[11]
if stage ~= 'STAGED' and stage ~= 'ACTIVE' then
  return err('ERR_STORAGE', 'invalid-continuity-stage')
end

if rtype(k(pfx, 'pending_mutation')) ~= 'none' then
  return err('ERR_STORAGE', 'pending-mutation-present')
end
if rtype(k(pfx, 'meta')) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-meta')
end
local actual_run = server_run_id()
if not actual_run or actual_run ~= exp_run_id then
  return err('ERR_STORAGE', 'run-id-mismatch')
end
local mv = redis.call(
  'HMGET', k(pfx, 'meta'),
  'schema_version', 'deployment_id', 'store_lineage', 'redis_run_id',
  'current_generation', 'last_now_ms', 'faulted', 'retired_under_fault',
  'separated', 'write_seq', 'grants_count', 'operations_count'
)
if mv[1] ~= '1' or mv[2] ~= exp_dep or mv[3] ~= exp_lineage or mv[4] ~= exp_run_id or
   mv[5] ~= exp_gen or mv[7] ~= '0' or mv[8] ~= '0' or mv[9] ~= '1' then
  return err('ERR_STORAGE', 'continuity-meta-mismatch')
end
local last_now = parse_u64(mv[6])
local seq = parse_u64(mv[10])
local min_seq = parse_u64(min_seq_s)
local host_wall = parse_u64(host_wall_s)
if not last_now or not seq or not min_seq or not host_wall or seq < min_seq then
  return err('ERR_STORAGE', 'write-seq-regression-or-invalid')
end
if host_wall < last_now then
  return err('ERR_UNSAFE_CLOCK', 'clock-behind-store')
end

local gkey = k(pfx, 'generation:' .. exp_gen)
local akey = k(pfx, 'authority:' .. exp_gen)
if rtype(gkey) ~= 'hash' or rtype(akey) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-generation-or-authority')
end
local gv = redis.call('HMGET', gkey, 'state', 'policy_digest', 'window_start_ms', 'window_end_ms')
local ws, we = parse_u64(gv[3]), parse_u64(gv[4])
if gv[1] ~= stage or gv[2] ~= exp_pdigest or not ws or not we or host_wall < ws or host_wall >= we then
  return err('ERR_STORAGE', 'generation-inactive-or-expired')
end
local av = redis.call('HMGET', akey, 'consumed', 'fenced', 'coordinator_boot', 'members_digest')
if stage == 'STAGED' then
  if av[1] ~= '0' or av[2] ~= '0' then
    return err('ERR_STORAGE', 'staged-authority-corrupt')
  end
else
  if av[1] ~= '1' or av[2] ~= '0' or av[3] ~= exp_coord or av[4] ~= exp_members then
    return err('ERR_STORAGE', 'coordinator-binding-mismatch')
  end
end
return { 'OK_CONTINUOUS', mv[10], mv[11] or '0', mv[12] or '0' }
