-- Read-only queries (allocation_at, allocation_last, status, metadata reads)
local pfx = ARGV[1]
local mode = ARGV[2]
local exp_run_id = ARGV[3]
local exp_dep = ARGV[4]
local exp_lineage = ARGV[5]
local gen_id = ARGV[6]

if rtype(k(pfx, 'pending_mutation')) ~= 'none' then
  return err('ERR_STORAGE', 'pending-mutation-present')
end
if rtype(k(pfx, 'meta')) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-meta')
end
local actual_run = server_run_id()
local mv = redis.call(
  'HMGET', k(pfx, 'meta'),
  'schema_version', 'deployment_id', 'store_lineage', 'redis_run_id',
  'faulted', 'retired_under_fault', 'last_now_ms', 'write_seq',
  'grants_count', 'operations_count', 'separated'
)
if not actual_run or actual_run ~= exp_run_id or mv[4] ~= exp_run_id then
  return err('ERR_STORAGE', 'run-id-mismatch')
end
if mv[1] ~= '1' or mv[2] ~= exp_dep or mv[3] ~= exp_lineage then
  return err('ERR_STORAGE', 'lineage-mismatch')
end
if mv[5] == '1' then
  return err('ERR_FAULTED', 'store-faulted')
end
if mv[5] ~= '0' or mv[6] ~= '0' then
  return err('ERR_STORAGE', 'invalid-fault-flag')
end
local last_now = parse_u64(mv[7])
local seq = parse_u64(mv[8])
if not last_now or not seq then
  return err('ERR_STORAGE', 'corrupt-meta-numbers')
end

if mode == 'last_now' then
  return ok_reply('OK_LAST_NOW', mv[7], mv[8])
elseif mode == 'allocation_at' then
  local epoch_id = ARGV[7]
  local principal = ARGV[8]
  local now_s = ARGV[9]
  local now = parse_u64(now_s)
  if not now then
    return err('ERR_UNSAFE_CLOCK', 'invalid-now')
  end
  if now < last_now then
    return err('ERR_UNSAFE_CLOCK', 'clock-before-last-now')
  end
  local akey = k(pfx, 'alloc:' .. epoch_id .. ':' .. principal)
  local agkey = k(pfx, 'alloc_grants:' .. epoch_id .. ':' .. principal)
  local a_t, ag_t = rtype(akey), rtype(agkey)
  if (a_t ~= 'none' and a_t ~= 'hash') or (ag_t ~= 'none' and ag_t ~= 'set') then
    return err('ERR_STORAGE', 'invalid-alloc-type')
  end
  if a_t == 'none' then
    if ag_t == 'set' and redis.call('SCARD', agkey) > 0 then
      return err('ERR_STORAGE', 'missing-alloc-with-existing-grants')
    end
    return ok_reply('OK_ALLOC', '0', '0')
  end
  local av = redis.call('HMGET', akey, 'allocated', 'reserved')
  if not parse_u64(av[1]) or not parse_u64(av[2]) then
    return err('ERR_STORAGE', 'corrupt-alloc-fields')
  end
  return ok_reply('OK_ALLOC', av[1], av[2])
elseif mode == 'status' then
  local gst = redis.call('HGET', k(pfx, 'generation:' .. gen_id), 'state')
  if not gst then
    return err('ERR_STORAGE', 'missing-generation')
  end
  return { 'OK_STATUS', mv[9], mv[10], gst, mv[8] }
elseif mode == 'state' then
  local gst = redis.call('HGET', k(pfx, 'generation:' .. gen_id), 'state')
  if not gst then
    return err('ERR_STORAGE', 'missing-generation')
  end
  return ok_reply('OK_STATE', gst)
elseif mode == 'authority' then
  local akey = k(pfx, 'authority:' .. gen_id)
  if rtype(akey) == 'none' then
    return ok_reply('OK_AUTHORITY', '0', '', '', '', '', '')
  end
  if rtype(akey) ~= 'hash' then
    return err('ERR_STORAGE', 'invalid-authority-type')
  end
  local av = redis.call('HMGET', akey, 'fenced', 'coordinator_boot', 'members_digest', 'context_hash', 'nonce_hash', 'issuer_key_id')
  return { 'OK_AUTHORITY', '1', av[1] or '0', av[2] or '', av[3] or '', av[4] or '', av[5] or '', av[6] or '' }
elseif mode == 'generation_policy' then
  local target_gen = ARGV[7]
  if not target_gen or target_gen == '' then
    return { 'OK_GEN_POLICY', '', '' }
  end
  local tgkey = k(pfx, 'generation:' .. target_gen)
  if rtype(tgkey) ~= 'hash' then
    return { 'OK_GEN_POLICY', '', '' }
  end
  local gv = redis.call('HMGET', tgkey, 'state', 'policy_json')
  return { 'OK_GEN_POLICY', gv[1] or '', gv[2] or '' }
else
  return err('ERR_STORAGE', 'unknown-query-mode')
end
