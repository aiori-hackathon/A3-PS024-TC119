-- commit_whole_response(pfx, run_id, dep_id, lineage, gen_id, grant_id, op_id, op_digest, batch_json, wire_resp, resp_digest, now_s, inject_phase3)
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local gen_id = ARGV[5]
local grant_id = ARGV[6]
local op_id = ARGV[7]
local op_digest = ARGV[8]
local batch_json = ARGV[9]
local wire_resp = ARGV[10]
local resp_digest = ARGV[11]
local now_s = ARGV[12]
local inject_phase3 = ARGV[13]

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
local okey = k(pfx, 'op:' .. grant_id)
if rtype(gkey) ~= 'hash' or rtype(okey) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-grant-or-op')
end
local grv = redis.call('HMGET', gkey, 'expires_ms', 'epoch_id', 'principal', 'count', 'state', 'generation_id')
local gexp, gep, gprin, gcnt, gst, ggen = parse_u64(grv[1]), grv[2], grv[3], parse_u64(grv[4]), grv[5], grv[6]
if not gexp or not gcnt or gst ~= 'RESERVED' or ggen ~= gen_id then
  return err('ERR_STORAGE', 'invalid-grant-state-for-complete')
end
if m.now >= gexp then
  clock_advance_if_needed(pfx, m)
  return err('ERR_WINDOW_CLOSED', 'voucher-expired')
end
local ov = redis.call('HMGET', okey, 'operation_id', 'operation_digest', 'requests_json', 'state', 'response_json')
if ov[1] ~= op_id or ov[2] ~= op_digest or ov[3] ~= batch_json then
  return err('ERR_STORAGE', 'op-binding-mismatch-on-complete')
end
if ov[4] == 'COMPLETED' then
  if ov[5] == wire_resp then
    clock_advance_if_needed(pfx, m)
    return ok_reply('OK_COMMITTED', '')
  end
  return err('ERR_STORAGE', 'completed-response-mismatch')
end
if ov[4] ~= 'RESERVED' then
  return err('ERR_STORAGE', 'invalid-op-state')
end

local akey = k(pfx, 'alloc:' .. gep .. ':' .. gprin)
if rtype(akey) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-alloc-for-complete')
end
local av = redis.call('HMGET', akey, 'pending_op_tokens', 'reserved')
local a_pend, a_res = parse_u64(av[1]), parse_u64(av[2])
if not a_pend or not a_res or a_pend < gcnt or a_res < gcnt then
  return err('ERR_STORAGE', 'corrupt-pending-counter')
end

-- Phase 2: pending_mutation
begin_pending(pfx, 'commit_whole_response', m, gen_id)

-- Phase 3: write COMPLETED response and decrement pending_op_tokens ONLY (keep alloc.reserved intact!)
redis.call(
  'HSET', okey,
  'response_json', wire_resp,
  'response_digest', resp_digest,
  'state', 'COMPLETED',
  'completed_at_ms', now_s
)
if inject_phase3 == '1' then
  redis.call('INCR', k(pfx, 'meta'))
end
redis.call('HSET', akey, 'pending_op_tokens', fmt_u64(a_pend - gcnt))

-- Phase 4: commit sequence & clear marker
commit_pending(pfx, m)
return ok_reply('OK_COMMITTED', '')
