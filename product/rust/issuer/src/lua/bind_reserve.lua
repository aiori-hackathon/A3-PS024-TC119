-- bind_reserve(pfx, run_id, dep_id, lineage, service_id, gen_id, grant_id, op_id, vcomm, desc_json, op_digest, batch_json, now_s, inject_phase3)
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local service_id = ARGV[5]
local gen_id = ARGV[6]
local grant_id = ARGV[7]
local op_id = ARGV[8]
local vcomm = ARGV[9]
local desc_json = ARGV[10]
local op_digest = ARGV[11]
local batch_json = ARGV[12]
local now_s = ARGV[13]
local inject_phase3 = ARGV[14]

local m, merr = load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_s)
if not m then
  return merr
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

local gkey = k(pfx, 'grant:' .. grant_id)
local g_t = rtype(gkey)
if g_t == 'none' then
  clock_advance_if_needed(pfx, m)
  return err('ERR_DENIED', 'unknown-grant')
end
if g_t ~= 'hash' then
  return err('ERR_STORAGE', 'invalid-grant-type')
end
local grv = redis.call('HMGET', gkey, 'registration_id', 'operation_id', 'voucher_commitment', 'generation_id', 'descriptor_json', 'expires_ms', 'epoch_id', 'principal', 'count', 'state', 'grant_mode')
local gregid, gopid, gvcomm, ggen, gdesc, gexp_s, gep, gprin, gcnt_s, gst, gmode =
  grv[1], grv[2], grv[3], grv[4], grv[5], grv[6], grv[7], grv[8], grv[9], grv[10], grv[11]
local gexp = parse_u64(gexp_s)
local gcnt = parse_u64(gcnt_s)
if gmode ~= 'batch_bound' and gmode ~= 'voucher_unbound' then
  return err('ERR_STORAGE', 'corrupt-grant-mode')
end
if gmode ~= 'voucher_unbound' then
  clock_advance_if_needed(pfx, m)
  return err('ERR_CONFLICT', 'wrong-grant-mode-for-bind')
end
if not is_hex(gregid, 32) or not is_hex(gvcomm, 64) or not gexp or not gcnt then
  return err('ERR_STORAGE', 'corrupt-grant-fields')
end
if rtype(k(pfx, 'idx:reg:' .. gregid)) ~= 'string' or redis.call('GET', k(pfx, 'idx:reg:' .. gregid)) ~= grant_id or
   rtype(k(pfx, 'idx:vcomm:' .. gvcomm)) ~= 'string' or redis.call('GET', k(pfx, 'idx:vcomm:' .. gvcomm)) ~= grant_id then
  return err('ERR_STORAGE', 'grant-index-mismatch')
end

if ggen ~= gen_id then
  clock_advance_if_needed(pfx, m)
  return err('ERR_RETIRED', 'grant-generation-retired')
end
if gvcomm ~= vcomm then
  clock_advance_if_needed(pfx, m)
  return err('ERR_DENIED', 'voucher-commitment-mismatch')
end
if gdesc ~= desc_json then
  clock_advance_if_needed(pfx, m)
  return err('ERR_CONFLICT', 'grant-descriptor-conflict')
end
if m.now >= gexp then
  clock_advance_if_needed(pfx, m)
  return err('ERR_WINDOW_CLOSED', 'voucher-expired')
end

local okey = k(pfx, 'op:' .. grant_id)
local op_t = rtype(okey)
if op_t ~= 'none' and op_t ~= 'hash' then
  return err('ERR_STORAGE', 'invalid-op-type')
end
if op_t == 'hash' then
  if gst ~= 'RESERVED' or not is_hex(gopid, 32) then
    return err('ERR_STORAGE', 'op-exists-for-non-reserved-grant')
  end
  if rtype(k(pfx, 'idx:op:' .. gopid)) ~= 'string' or redis.call('GET', k(pfx, 'idx:op:' .. gopid)) ~= grant_id then
    return err('ERR_STORAGE', 'grant-op-index-mismatch')
  end
  local ov = redis.call('HMGET', okey, 'operation_id', 'operation_digest', 'requests_json', 'state', 'response_json')
  if ov[1] ~= gopid or gopid ~= op_id or ov[2] ~= op_digest or ov[3] ~= batch_json then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'operation-payload-conflict')
  end
  if ov[4] == 'COMPLETED' then
    if type(ov[5]) ~= 'string' or #ov[5] == 0 then
      return err('ERR_STORAGE', 'completed-op-missing-response')
    end
    clock_advance_if_needed(pfx, m)
    return ok_reply('OK_COMPLETED', ov[5])
  elseif ov[4] == 'RESERVED' then
    clock_advance_if_needed(pfx, m)
    return ok_reply('OK_PENDING', '')
  else
    return err('ERR_STORAGE', 'invalid-op-state')
  end
end

if gst ~= 'REGISTERED' or gopid ~= '' then
  return err('ERR_STORAGE', 'invalid-unbound-grant-state')
end

local op_idx = k(pfx, 'idx:op:' .. op_id)
local op_idx_t = rtype(op_idx)
if op_idx_t ~= 'none' and op_idx_t ~= 'string' then
  return err('ERR_STORAGE', 'invalid-op-index-type')
end
if op_idx_t == 'string' then
  local target = redis.call('GET', op_idx)
  if not is_hex(target, 32) or rtype(k(pfx, 'grant:' .. target)) ~= 'hash' then
    return err('ERR_STORAGE', 'dangling-op-index')
  end
  clock_advance_if_needed(pfx, m)
  return err('ERR_CONFLICT', 'duplicate-operation-id')
end

local akey = k(pfx, 'alloc:' .. gep .. ':' .. gprin)
if rtype(akey) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-alloc-for-reserve')
end
local av = redis.call('HMGET', akey, 'reserved', 'pending_op_tokens', 'allocated')
local a_res, a_pend, a_alloc = parse_u64(av[1]), parse_u64(av[2]), parse_u64(av[3])
if not a_res or not a_pend or not a_alloc or a_res + gcnt > a_alloc or a_pend + gcnt > a_alloc then
  return err('ERR_STORAGE', 'corrupt-alloc-counters')
end

begin_pending(pfx, 'bind_reserve', m, gen_id)

redis.call(
  'HSET', okey,
  'operation_id', op_id,
  'grant_id', grant_id,
  'operation_digest', op_digest,
  'requests_json', batch_json,
  'state', 'RESERVED',
  'response_json', '',
  'response_digest', '',
  'completed_at_ms', '',
  'payload_compacted', '0'
)
if inject_phase3 == '1' then
  redis.call('INCR', k(pfx, 'meta'))
end
redis.call('HSET', gkey, 'state', 'RESERVED', 'operation_id', op_id)
redis.call('SET', op_idx, grant_id)
redis.call('HSET', akey, 'reserved', fmt_u64(a_res + gcnt), 'pending_op_tokens', fmt_u64(a_pend + gcnt))
redis.call('HSET', k(pfx, 'meta'), 'operations_count', fmt_u64(m.ops_n + 1))

commit_pending(pfx, m)
return ok_reply('OK_RESERVED', '')
