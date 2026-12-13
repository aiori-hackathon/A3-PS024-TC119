-- Phase 1 validation for explicit_create (expects empty prefix)
local pfx = ARGV[1]
local service_id = ARGV[2]
local exp_run_id = ARGV[3]
local dep_id = ARGV[4]
local lineage = ARGV[5]
local gen_id = ARGV[6]
local epoch_id = ARGV[7]
local start_s = ARGV[8]
local end_s = ARGV[9]
local quota_s = ARGV[10]
local w_start_s = ARGV[11]
local w_end_s = ARGV[12]
local policy_digest = ARGV[13]
local policy_json = ARGV[14]
local now_s = ARGV[15]

local actual_run = server_run_id()
if not actual_run or actual_run ~= exp_run_id then
  return err('ERR_STORAGE', 'run-id-mismatch')
end
local now = parse_u64(now_s)
if not now then
  return err('ERR_UNSAFE_CLOCK', 'invalid-now')
end
local must_absent = {
  'meta', 'pending_mutation', 'epochs', 'generations',
  'singleton:current_generation', 'singleton:live_generation',
  'idx:grants_by_expiry',
  'epoch:' .. epoch_id,
  'idx:epoch_bounds:' .. start_s .. ':' .. end_s,
  'generation:' .. gen_id,
  'idx:policy_digest:' .. policy_digest,
}
for _, suffix in ipairs(must_absent) do
  if rtype(k(pfx, suffix)) ~= 'none' then
    return err('ERR_ALREADY_INITIALIZED', suffix)
  end
end

-- Phase 2: pending_mutation (seq 1)
redis.call(
  'HSET', k(pfx, 'pending_mutation'),
  'op_name', 'explicit_create',
  'target_seq', '1',
  'owner_boot', 'single',
  'generation_id', gen_id,
  'started_now_ms', now_s
)

-- Phase 3: domain writes
redis.call(
  'HSET', k(pfx, 'meta'),
  'schema_version', '1',
  'format_version', '2',
  'service_id', service_id,
  'deployment_id', dep_id,
  'store_lineage', lineage,
  'redis_run_id', exp_run_id,
  'current_generation', gen_id,
  'last_now_ms', now_s,
  'faulted', '0',
  'retired_under_fault', '0',
  'separated', '0',
  'write_seq', '1',
  'epochs_count', '1',
  'generations_count', '1',
  'grants_count', '0',
  'operations_count', '0'
)
redis.call('SADD', k(pfx, 'epochs'), epoch_id)
redis.call(
  'HSET', k(pfx, 'epoch:' .. epoch_id),
  'epoch_id', epoch_id,
  'service_id', service_id,
  'start_ms', start_s,
  'end_ms', end_s,
  'quota', quota_s
)
redis.call('SET', k(pfx, 'idx:epoch_bounds:' .. start_s .. ':' .. end_s), epoch_id)
redis.call('SADD', k(pfx, 'generations'), gen_id)
redis.call(
  'HSET', k(pfx, 'generation:' .. gen_id),
  'generation_id', gen_id,
  'service_id', service_id,
  'epoch_id', epoch_id,
  'policy_digest', policy_digest,
  'policy_json', policy_json,
  'state', 'CURRENT',
  'window_start_ms', w_start_s,
  'window_end_ms', w_end_s
)
redis.call('SET', k(pfx, 'idx:policy_digest:' .. policy_digest), gen_id)
redis.call('SET', k(pfx, 'singleton:current_generation'), gen_id)

-- Phase 4: clear pending_mutation cleanly
redis.call('DEL', k(pfx, 'pending_mutation'))
return ok_reply('OK_CREATED', '1')
