-- register_and_allocate(pfx, run_id, dep_id, lineage, service_id, gen_id, epoch_id, start_ms, end_ms, quota, reg_id, op_id, vcomm, principal, count, desc_digest, desc_json, new_grant_id, ack_json, new_expires_ms, now_s, inject_phase3, cur_epoch_id)
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local service_id = ARGV[5]
local gen_id = ARGV[6]
local epoch_id = ARGV[7]
local ep_start_s = ARGV[8]
local ep_end_s = ARGV[9]
local quota_s = ARGV[10]
local reg_id = ARGV[11]
local op_id = ARGV[12]
local vcomm = ARGV[13]
local principal = ARGV[14]
local count_s = ARGV[15]
local desc_digest = ARGV[16]
local desc_json = ARGV[17]
local new_grant_id = ARGV[18]
local ack_json = ARGV[19]
local new_expires_s = ARGV[20]
local now_s = ARGV[21]
local inject_phase3 = ARGV[22]
local cur_epoch_id = ARGV[23]

local m, merr = load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_s)
if not m then
  return merr
end
if m.service_id ~= service_id then
  return err('ERR_STORAGE', 'service-mismatch')
end
local gen_key = k(pfx, 'generation:' .. gen_id)
if rtype(gen_key) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-generation')
end
local gv = redis.call('HMGET', gen_key, 'state', 'window_start_ms', 'window_end_ms')
local gstate, ws, we = gv[1], parse_u64(gv[2]), parse_u64(gv[3])
if not ws or not we then
  return err('ERR_STORAGE', 'corrupt-generation-window')
end
if gstate ~= 'CURRENT' and gstate ~= 'ACTIVE' then
  clock_advance_if_needed(pfx, m)
  return err('ERR_RETIRED', gstate or '')
end
if m.now < ws or m.now >= we then
  clock_advance_if_needed(pfx, m)
  return err('ERR_WINDOW_CLOSED', 'generation-window-closed')
end

-- Check idempotency via idx:reg
local reg_idx = k(pfx, 'idx:reg:' .. reg_id)
local reg_t = rtype(reg_idx)
if reg_t ~= 'none' and reg_t ~= 'string' then
  return err('ERR_STORAGE', 'invalid-reg-index-type')
end
if reg_t == 'string' then
  local gid = redis.call('GET', reg_idx)
  if not is_hex(gid, 32) or rtype(k(pfx, 'grant:' .. gid)) ~= 'hash' then
    return err('ERR_STORAGE', 'dangling-reg-index')
  end
  local gvals = redis.call('HMGET', k(pfx, 'grant:' .. gid), 'principal', 'descriptor_json', 'ack_json', 'expires_ms', 'grant_mode')
  if gvals[5] ~= 'batch_bound' and gvals[5] ~= 'voucher_unbound' then
    return err('ERR_STORAGE', 'corrupt-grant-mode')
  end
  if gvals[5] ~= 'batch_bound' or gvals[1] ~= principal or gvals[2] ~= desc_json then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'registration-binding-conflict')
  end
  local exp_ms = parse_u64(gvals[4])
  if not exp_ms or type(gvals[3]) ~= 'string' or #gvals[3] == 0 then
    return err('ERR_STORAGE', 'corrupt-existing-grant')
  end
  if m.now >= exp_ms then
    clock_advance_if_needed(pfx, m)
    return err('ERR_WINDOW_CLOSED', 'voucher-expired')
  end
  clock_advance_if_needed(pfx, m)
  return ok_reply('OK_EXISTING', gvals[3])
end

-- Fresh registration checks
local op_idx = k(pfx, 'idx:op:' .. op_id)
local vc_idx = k(pfx, 'idx:vcomm:' .. vcomm)
local op_t, vc_t = rtype(op_idx), rtype(vc_idx)
if (op_t ~= 'none' and op_t ~= 'string') or (vc_t ~= 'none' and vc_t ~= 'string') then
  return err('ERR_STORAGE', 'invalid-uniqueness-index-type')
end
if op_t == 'string' then
  local target = redis.call('GET', op_idx)
  if not is_hex(target, 32) or rtype(k(pfx, 'grant:' .. target)) ~= 'hash' then
    return err('ERR_STORAGE', 'dangling-op-index')
  end
  clock_advance_if_needed(pfx, m)
  return err('ERR_CONFLICT', 'duplicate-operation-id')
end
if vc_t == 'string' then
  local target = redis.call('GET', vc_idx)
  if not is_hex(target, 32) or rtype(k(pfx, 'grant:' .. target)) ~= 'hash' then
    return err('ERR_STORAGE', 'dangling-vcomm-index')
  end
  clock_advance_if_needed(pfx, m)
  return err('ERR_CONFLICT', 'duplicate-voucher-commitment')
end
if m.grants_n >= MAX_GRANTS then
  clock_advance_if_needed(pfx, m)
  return err('ERR_CAPACITY', 'max-grants-reached')
end
if #cur_epoch_id == 0 or epoch_id ~= cur_epoch_id then
  clock_advance_if_needed(pfx, m)
  return err('ERR_DENIED', 'quota-epoch-mismatch')
end

local quota = parse_u64(quota_s)
local count = parse_u64(count_s)
local new_exp = parse_u64(new_expires_s)
if not quota or not count or count < 1 or count > quota or not new_exp then
  return err('ERR_STORAGE', 'invalid-numeric-args')
end

local ep_key = k(pfx, 'epoch:' .. epoch_id)
local ep_t = rtype(ep_key)
local eb_key = k(pfx, 'idx:epoch_bounds:' .. ep_start_s .. ':' .. ep_end_s)
local eb_t = rtype(eb_key)
if (ep_t ~= 'none' and ep_t ~= 'hash') or (eb_t ~= 'none' and eb_t ~= 'string') then
  return err('ERR_STORAGE', 'invalid-epoch-type')
end
if ep_t == 'hash' then
  local ev = redis.call('HMGET', ep_key, 'start_ms', 'end_ms', 'quota', 'service_id')
  if ev[1] ~= ep_start_s or ev[2] ~= ep_end_s or ev[3] ~= quota_s or ev[4] ~= service_id then
    return err('ERR_STORAGE', 'epoch-bounds-mismatch')
  end
  if eb_t ~= 'string' or redis.call('GET', eb_key) ~= epoch_id then
    return err('ERR_STORAGE', 'epoch-index-mismatch')
  end
elseif eb_t ~= 'none' then
  return err('ERR_STORAGE', 'epoch-bounds-exists-without-epoch')
end

local akey = k(pfx, 'alloc:' .. epoch_id .. ':' .. principal)
local agkey = k(pfx, 'alloc_grants:' .. epoch_id .. ':' .. principal)
local a_t, ag_t = rtype(akey), rtype(agkey)
if (a_t ~= 'none' and a_t ~= 'hash') or (ag_t ~= 'none' and ag_t ~= 'set') then
  return err('ERR_STORAGE', 'invalid-alloc-type')
end
local allocated = 0
if a_t == 'none' then
  if ag_t == 'set' and redis.call('SCARD', agkey) > 0 then
    return err('ERR_STORAGE', 'missing-alloc-with-existing-grants')
  end
else
  local av = redis.call('HMGET', akey, 'allocated', 'quota', 'reserved', 'pending_op_tokens')
  local al, aq, rs, po = parse_u64(av[1]), parse_u64(av[2]), parse_u64(av[3]), parse_u64(av[4])
  if not al or not aq or not rs or not po or aq ~= quota then
    return err('ERR_STORAGE', 'corrupt-alloc-fields')
  end
  allocated = al
end
if allocated + count > quota then
  clock_advance_if_needed(pfx, m)
  return err('ERR_DENIED', 'quota-exhausted')
end
if rtype(k(pfx, 'grant:' .. new_grant_id)) ~= 'none' then
  return err('ERR_STORAGE', 'grant-id-collision')
end

-- Phase 2: pending_mutation
begin_pending(pfx, 'register_and_allocate', m, gen_id)

-- Phase 3: bounded domain writes
if ep_t == 'none' then
  redis.call('SADD', k(pfx, 'epochs'), epoch_id)
  redis.call('HSET', ep_key, 'epoch_id', epoch_id, 'service_id', service_id, 'start_ms', ep_start_s, 'end_ms', ep_end_s, 'quota', quota_s)
  redis.call('SET', eb_key, epoch_id)
  redis.call('HSET', k(pfx, 'meta'), 'epochs_count', fmt_u64(m.epochs_n + 1))
end
if a_t == 'none' then
  redis.call('HSET', akey, 'service_id', service_id, 'epoch_id', epoch_id, 'principal', principal, 'quota', quota_s, 'allocated', fmt_u64(count), 'reserved', '0', 'pending_op_tokens', '0')
else
  redis.call('HSET', akey, 'allocated', fmt_u64(allocated + count))
end
if inject_phase3 == '1' then
  -- Test-only simulated runtime error after first Phase 3 write (leaves pending_mutation set)
  redis.call('INCR', k(pfx, 'meta'))
end
redis.call('SADD', agkey, new_grant_id)
redis.call(
  'HSET', k(pfx, 'grant:' .. new_grant_id),
  'registration_id', reg_id,
  'operation_id', op_id,
  'grant_id', new_grant_id,
  'voucher_commitment', vcomm,
  'grant_mode', 'batch_bound',
  'service_id', service_id,
  'epoch_id', epoch_id,
  'principal', principal,
  'generation_id', gen_id,
  'descriptor_digest', desc_digest,
  'descriptor_json', desc_json,
  'ack_json', ack_json,
  'expires_ms', new_expires_s,
  'count', count_s,
  'state', 'REGISTERED'
)
redis.call('SET', reg_idx, new_grant_id)
redis.call('SET', op_idx, new_grant_id)
redis.call('SET', vc_idx, new_grant_id)
redis.call('SADD', k(pfx, 'idx:grants_by_gen:' .. gen_id), new_grant_id)
redis.call('ZADD', k(pfx, 'idx:grants_by_expiry'), new_exp, new_grant_id)
redis.call('HSET', k(pfx, 'meta'), 'grants_count', fmt_u64(m.grants_n + 1))

-- Phase 4: commit clock/sequence & clear marker
commit_pending(pfx, m)
return ok_reply('OK_NEW', ack_json)
