-- Strict open verification (before per-generation grant reconciliation)
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local exp_service = ARGV[5]
local exp_gen = ARGV[6]
local exp_policy_digest = ARGV[7]
local exp_policy_json = ARGV[8]
local exp_anchor_epoch = ARGV[9]
local exp_anchor_start = ARGV[10]
local exp_anchor_end = ARGV[11]
local exp_quota = ARGV[12]
local exp_separated = ARGV[13]
local now_s = ARGV[14]

local m, merr = load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_s)
if not m then
  return merr
end
local expected_format = exp_separated == '1' and '3' or '2'
if m.service_id ~= exp_service or m.separated ~= exp_separated or m.format_version ~= expected_format then
  return err('ERR_UNINITIALIZED', 'format-or-service-mismatch')
end
if m.current_generation ~= exp_gen then
  return err('ERR_POLICY_MISMATCH', 'current-generation-mismatch')
end
if m.gens_n < 1 or m.gens_n > MAX_GENERATIONS or m.grants_n > MAX_GRANTS then
  return err('ERR_STORAGE', 'count-bounds-exceeded')
end
if redis.call('SCARD', k(pfx, 'epochs')) ~= m.epochs_n or redis.call('SCARD', k(pfx, 'generations')) ~= m.gens_n then
  return err('ERR_STORAGE', 'epoch-or-generation-card-mismatch')
end
local expiry_card = rtype(k(pfx, 'idx:grants_by_expiry')) == 'zset' and redis.call('ZCARD', k(pfx, 'idx:grants_by_expiry')) or 0
if expiry_card ~= m.grants_n then
  return err('ERR_STORAGE', 'expiry-index-card-mismatch')
end
if rtype(k(pfx, 'generation:' .. exp_gen)) ~= 'hash' or rtype(k(pfx, 'epoch:' .. exp_anchor_epoch)) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-current-gen-or-epoch')
end
local gen_vals = redis.call('HMGET', k(pfx, 'generation:' .. exp_gen), 'policy_digest', 'policy_json', 'state', 'epoch_id', 'service_id')
if gen_vals[1] ~= exp_policy_digest or gen_vals[2] ~= exp_policy_json or gen_vals[4] ~= exp_anchor_epoch or gen_vals[5] ~= exp_service then
  return err('ERR_POLICY_MISMATCH', 'policy-mismatch')
end
if rtype(k(pfx, 'idx:policy_digest:' .. exp_policy_digest)) ~= 'string' or redis.call('GET', k(pfx, 'idx:policy_digest:' .. exp_policy_digest)) ~= exp_gen then
  return err('ERR_STORAGE', 'policy-index-mismatch')
end
local ep_vals = redis.call('HMGET', k(pfx, 'epoch:' .. exp_anchor_epoch), 'start_ms', 'end_ms', 'quota', 'service_id')
if ep_vals[1] ~= exp_anchor_start or ep_vals[2] ~= exp_anchor_end or ep_vals[3] ~= exp_quota or ep_vals[4] ~= exp_service then
  return err('ERR_STORAGE', 'anchor-epoch-mismatch')
end

local current_count = 0
local live_count = 0
local gens = redis.call('SMEMBERS', k(pfx, 'generations'))
local total_gen_grants = 0
for _, gid in ipairs(gens) do
  if not is_hex(gid, 32) or rtype(k(pfx, 'generation:' .. gid)) ~= 'hash' then
    return err('ERR_STORAGE', 'corrupt-generation-member')
  end
  local st = redis.call('HGET', k(pfx, 'generation:' .. gid), 'state')
  if st == 'CURRENT' then
    current_count = current_count + 1
  elseif st == 'STAGED' or st == 'ACTIVE' or st == 'REVOKING' then
    live_count = live_count + 1
  elseif st ~= 'RETIRED' then
    return err('ERR_STORAGE', 'invalid-generation-state')
  end
  if st ~= 'CURRENT' then
    local ak = k(pfx, 'authority:' .. gid)
    if rtype(ak) ~= 'hash' then
      return err('ERR_STORAGE', 'missing-authority')
    end
    local av = redis.call('HMGET', ak, 'issuer_key_id', 'context_hash', 'nonce_hash')
    if not is_hex(av[1], 64) or not is_hex(av[2], 64) or not is_hex(av[3], 64) then
      return err('ERR_STORAGE', 'corrupt-authority-hashes')
    end
    if rtype(k(pfx, 'idx:issuer_key:' .. av[1])) ~= 'string' or redis.call('GET', k(pfx, 'idx:issuer_key:' .. av[1])) ~= gid or
       rtype(k(pfx, 'idx:holder_secret:' .. av[2])) ~= 'string' or redis.call('GET', k(pfx, 'idx:holder_secret:' .. av[2])) ~= gid or
       rtype(k(pfx, 'idx:holder_secret:' .. av[3])) ~= 'string' or redis.call('GET', k(pfx, 'idx:holder_secret:' .. av[3])) ~= gid then
      return err('ERR_STORAGE', 'authority-key-index-mismatch')
    end
  end
  local gset = k(pfx, 'idx:grants_by_gen:' .. gid)
  local gset_t = rtype(gset)
  if gset_t ~= 'none' and gset_t ~= 'set' then
    return err('ERR_STORAGE', 'invalid-gen-grant-set')
  end
  if gset_t == 'set' then
    total_gen_grants = total_gen_grants + redis.call('SCARD', gset)
  end
end
if current_count > 1 or live_count > 1 or total_gen_grants ~= m.grants_n then
  return err('ERR_STORAGE', 'singleton-or-grant-count-mismatch')
end
if (current_count == 1 and rtype(k(pfx, 'singleton:current_generation')) ~= 'string') or (current_count == 0 and rtype(k(pfx, 'singleton:current_generation')) ~= 'none') then
  return err('ERR_STORAGE', 'current-singleton-mismatch')
end
if (live_count == 1 and rtype(k(pfx, 'singleton:live_generation')) ~= 'string') or (live_count == 0 and rtype(k(pfx, 'singleton:live_generation')) ~= 'none') then
  return err('ERR_STORAGE', 'live-singleton-mismatch')
end

if exp_separated == '1' and gen_vals[3] == 'ACTIVE' then
  if rtype(k(pfx, 'authority:' .. exp_gen)) ~= 'hash' then
    return err('ERR_STORAGE', 'missing-authority-hash')
  end
  local cb = redis.call('HMGET', k(pfx, 'authority:' .. exp_gen), 'coordinator_boot', 'members_digest', 'consumed')
  if not is_hex(cb[1], 32) or not is_hex(cb[2], 64) or cb[3] ~= '1' then
    return err('ERR_STORAGE', 'missing-coordinator-binding')
  end
end

local epoch_rows = {}
for _, eid in ipairs(redis.call('SMEMBERS', k(pfx, 'epochs'))) do
  if not is_hex(eid, 64) or rtype(k(pfx, 'epoch:' .. eid)) ~= 'hash' then
    return err('ERR_STORAGE', 'corrupt-epoch-entry')
  end
  local ev = redis.call('HMGET', k(pfx, 'epoch:' .. eid), 'start_ms', 'end_ms', 'quota', 'service_id')
  if not ev[1] or not ev[2] or not ev[3] or ev[4] ~= exp_service then
    return err('ERR_STORAGE', 'corrupt-epoch-fields')
  end
  local bkey = k(pfx, 'idx:epoch_bounds:' .. ev[1] .. ':' .. ev[2])
  if rtype(bkey) ~= 'string' or redis.call('GET', bkey) ~= eid then
    return err('ERR_STORAGE', 'epoch-bounds-index-mismatch')
  end
  table.insert(epoch_rows, eid .. ':' .. ev[1] .. ':' .. ev[2] .. ':' .. ev[3])
end

return { 'OK_OPEN', fmt_u64(m.grants_n), fmt_u64(m.ops_n), fmt_u64(m.write_seq), gens, epoch_rows }
