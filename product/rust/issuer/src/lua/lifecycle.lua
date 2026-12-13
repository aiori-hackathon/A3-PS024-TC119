-- Lifecycle operations dispatched by mode = ARGV[2]
local pfx = ARGV[1]
local mode = ARGV[2]
local exp_run_id = ARGV[3]
local exp_dep = ARGV[4]
local exp_lineage = ARGV[5]
local gen_id = ARGV[6]
local now_s = ARGV[7]

if mode == 'offline_retire_faulted' then
  if rtype(k(pfx, 'meta')) ~= 'hash' then
    return err('ERR_UNINITIALIZED', 'missing-meta')
  end
  local actual_run = server_run_id()
  if not actual_run or actual_run ~= exp_run_id then
    return err('ERR_STORAGE', 'run-id-mismatch')
  end
  local mv = redis.call('HMGET', k(pfx, 'meta'), 'schema_version', 'deployment_id', 'store_lineage', 'redis_run_id', 'write_seq')
  if mv[1] ~= '1' or mv[2] ~= exp_dep or mv[3] ~= exp_lineage or mv[4] ~= exp_run_id then
    return err('ERR_STORAGE', 'lineage-mismatch')
  end
  local seq = parse_u64(mv[5])
  local next_seq = (seq and seq < MAX_SAFE) and fmt_u64(seq + 1) or mv[5]
  if rtype(k(pfx, 'generation:' .. gen_id)) == 'hash' then
    redis.call('HSET', k(pfx, 'generation:' .. gen_id), 'state', 'RETIRED')
  end
  if rtype(k(pfx, 'authority:' .. gen_id)) == 'hash' then
    redis.call('HSET', k(pfx, 'authority:' .. gen_id), 'fenced', '1')
  end
  if rtype(k(pfx, 'singleton:live_generation')) == 'string' and redis.call('GET', k(pfx, 'singleton:live_generation')) == gen_id then
    redis.call('DEL', k(pfx, 'singleton:live_generation'))
  end
  if rtype(k(pfx, 'singleton:current_generation')) == 'string' and redis.call('GET', k(pfx, 'singleton:current_generation')) == gen_id then
    redis.call('DEL', k(pfx, 'singleton:current_generation'))
  end
  redis.call('HSET', k(pfx, 'meta'), 'faulted', '1', 'retired_under_fault', '1', 'write_seq', next_seq)
  return ok_reply('OK_TRANSITION', next_seq)
end

local m, merr = load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_s)
if not m then
  return merr
end
local gkey = k(pfx, 'generation:' .. gen_id)
if rtype(gkey) ~= 'hash' then
  return err('ERR_STORAGE', 'missing-generation')
end
local gv = redis.call('HMGET', gkey, 'state', 'window_start_ms', 'window_end_ms', 'service_id', 'epoch_id')
local gstate, ws, we, svc = gv[1], parse_u64(gv[2]), parse_u64(gv[3]), gv[4]
if not ws or not we then
  return err('ERR_STORAGE', 'corrupt-generation')
end

if mode == 'enable_separated' then
  if m.separated ~= '0' or gstate ~= 'STAGED' or m.grants_n ~= 0 then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'enable-separated-precondition')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', k(pfx, 'meta'), 'separated', '1', 'format_version', '3')
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'stage_initial' then
  local key_id, ctx_h, non_h = ARGV[8], ARGV[9], ARGV[10]
  if m.grants_n ~= 0 or gstate ~= 'CURRENT' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'stage-initial-precondition')
  end
  if rtype(k(pfx, 'authority:' .. gen_id)) ~= 'none' or
     rtype(k(pfx, 'idx:issuer_key:' .. key_id)) ~= 'none' or
     rtype(k(pfx, 'idx:holder_secret:' .. ctx_h)) ~= 'none' or
     rtype(k(pfx, 'idx:holder_secret:' .. non_h)) ~= 'none' then
    return err('ERR_STORAGE', 'authority-already-exists')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', gkey, 'state', 'STAGED')
  redis.call('DEL', k(pfx, 'singleton:current_generation'))
  redis.call('SET', k(pfx, 'singleton:live_generation'), gen_id)
  redis.call(
    'HSET', k(pfx, 'authority:' .. gen_id),
    'generation_id', gen_id,
    'issuer_key_id', key_id,
    'context_hash', ctx_h,
    'nonce_hash', non_h,
    'consumed', '0',
    'fenced', '0',
    'coordinator_boot', '',
    'members_digest', '',
    'owner_boot', '',
    'retained_payloads_cleared', '0'
  )
  redis.call('SET', k(pfx, 'idx:issuer_key:' .. key_id), gen_id)
  redis.call('SET', k(pfx, 'idx:holder_secret:' .. ctx_h), gen_id)
  redis.call('SET', k(pfx, 'idx:holder_secret:' .. non_h), gen_id)
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'activate_generation' or mode == 'activate_separated' then
  local want_sep = mode == 'activate_separated' and '1' or '0'
  if m.separated ~= want_sep then
    return err('ERR_POLICY_MISMATCH', 'separated-mode-mismatch')
  end
  if m.now < ws or m.now >= we then
    clock_advance_if_needed(pfx, m)
    return err('ERR_WINDOW_CLOSED', 'activate-outside-window')
  end
  local akey = k(pfx, 'authority:' .. gen_id)
  if rtype(akey) ~= 'hash' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'missing-authority')
  end
  local av = redis.call('HMGET', akey, 'consumed', 'fenced', 'coordinator_boot', 'members_digest')
  if gstate ~= 'STAGED' or av[1] ~= '0' or av[2] ~= '0' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'activate-precondition')
  end
  if mode == 'activate_separated' and (av[3] ~= '' or av[4] ~= '') then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'coordinator-already-bound')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', akey, 'consumed', '1')
  if mode == 'activate_separated' then
    redis.call('HSET', akey, 'coordinator_boot', ARGV[8], 'members_digest', ARGV[9])
  end
  redis.call('HSET', gkey, 'state', 'ACTIVE')
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'begin_revoke' then
  if gstate ~= 'STAGED' and gstate ~= 'ACTIVE' and gstate ~= 'REVOKING' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'begin-revoke-state')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', gkey, 'state', 'REVOKING')
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'finish_fence' then
  local akey = k(pfx, 'authority:' .. gen_id)
  if gstate ~= 'REVOKING' or rtype(akey) ~= 'hash' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'finish-fence-precondition')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', gkey, 'state', 'RETIRED')
  redis.call('HSET', akey, 'fenced', '1', 'owner_boot', '')
  if rtype(k(pfx, 'singleton:live_generation')) == 'string' and redis.call('GET', k(pfx, 'singleton:live_generation')) == gen_id then
    redis.call('DEL', k(pfx, 'singleton:live_generation'))
  end
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'retire' then
  if gstate ~= 'CURRENT' and gstate ~= 'RETIRED' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'retire-state')
  end
  begin_pending(pfx, mode, m, gen_id)
  redis.call('HSET', gkey, 'state', 'RETIRED')
  if rtype(k(pfx, 'singleton:current_generation')) == 'string' and redis.call('GET', k(pfx, 'singleton:current_generation')) == gen_id then
    redis.call('DEL', k(pfx, 'singleton:current_generation'))
  end
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))

elseif mode == 'stage_successor' then
  local next_gen = ARGV[8]
  local next_ep = ARGV[9]
  local next_start_s = ARGV[10]
  local next_end_s = ARGV[11]
  local next_quota_s = ARGV[12]
  local next_ws_s = ARGV[13]
  local next_we_s = ARGV[14]
  local next_pdigest = ARGV[15]
  local next_pjson = ARGV[16]
  local next_key_id = ARGV[17]
  local next_ctx_h = ARGV[18]
  local next_non_h = ARGV[19]
  local same_ep = ARGV[20] == '1'

  if m.gens_n >= MAX_GENERATIONS then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CAPACITY', 'max-generations-reached')
  end
  local old_akey = k(pfx, 'authority:' .. gen_id)
  if rtype(old_akey) ~= 'hash' or gstate ~= 'RETIRED' or redis.call('HGET', old_akey, 'fenced') ~= '1' or rtype(k(pfx, 'singleton:live_generation')) ~= 'none' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'old-generation-not-fenced')
  end
  if rtype(k(pfx, 'generation:' .. next_gen)) ~= 'none' or
     rtype(k(pfx, 'idx:policy_digest:' .. next_pdigest)) ~= 'none' or
     rtype(k(pfx, 'idx:issuer_key:' .. next_key_id)) ~= 'none' or
     rtype(k(pfx, 'idx:holder_secret:' .. next_ctx_h)) ~= 'none' or
     rtype(k(pfx, 'idx:holder_secret:' .. next_non_h)) ~= 'none' then
    clock_advance_if_needed(pfx, m)
    return err('ERR_CONFLICT', 'successor-identity-or-keys-reused')
  end
  local ep_key = k(pfx, 'epoch:' .. next_ep)
  local ep_t = rtype(ep_key)
  local eb_key = k(pfx, 'idx:epoch_bounds:' .. next_start_s .. ':' .. next_end_s)
  local eb_t = rtype(eb_key)
  if same_ep then
    if ep_t ~= 'hash' or eb_t ~= 'string' or redis.call('GET', eb_key) ~= next_ep then
      return err('ERR_STORAGE', 'missing-same-epoch')
    end
    local ev = redis.call('HMGET', ep_key, 'start_ms', 'end_ms', 'quota', 'service_id')
    if ev[1] ~= next_start_s or ev[2] ~= next_end_s or ev[3] ~= next_quota_s or ev[4] ~= svc then
      return err('ERR_STORAGE', 'same-epoch-mismatch')
    end
  else
    if ep_t ~= 'none' or eb_t ~= 'none' then
      clock_advance_if_needed(pfx, m)
      return err('ERR_CONFLICT', 'epoch-already-exists')
    end
  end

  begin_pending(pfx, mode, m, next_gen)
  if not same_ep then
    redis.call('SADD', k(pfx, 'epochs'), next_ep)
    redis.call('HSET', ep_key, 'epoch_id', next_ep, 'service_id', svc, 'start_ms', next_start_s, 'end_ms', next_end_s, 'quota', next_quota_s)
    redis.call('SET', eb_key, next_ep)
    redis.call('HSET', k(pfx, 'meta'), 'epochs_count', fmt_u64(m.epochs_n + 1))
  end
  redis.call('SADD', k(pfx, 'generations'), next_gen)
  redis.call(
    'HSET', k(pfx, 'generation:' .. next_gen),
    'generation_id', next_gen,
    'service_id', svc,
    'epoch_id', next_ep,
    'policy_digest', next_pdigest,
    'policy_json', next_pjson,
    'state', 'STAGED',
    'window_start_ms', next_ws_s,
    'window_end_ms', next_we_s
  )
  redis.call('SET', k(pfx, 'idx:policy_digest:' .. next_pdigest), next_gen)
  redis.call('SET', k(pfx, 'singleton:live_generation'), next_gen)
  redis.call(
    'HSET', k(pfx, 'authority:' .. next_gen),
    'generation_id', next_gen,
    'issuer_key_id', next_key_id,
    'context_hash', next_ctx_h,
    'nonce_hash', next_non_h,
    'consumed', '0',
    'fenced', '0',
    'coordinator_boot', '',
    'members_digest', '',
    'owner_boot', '',
    'retained_payloads_cleared', '0'
  )
  redis.call('SET', k(pfx, 'idx:issuer_key:' .. next_key_id), next_gen)
  redis.call('SET', k(pfx, 'idx:holder_secret:' .. next_ctx_h), next_gen)
  redis.call('SET', k(pfx, 'idx:holder_secret:' .. next_non_h), next_gen)
  redis.call('HSET', k(pfx, 'meta'), 'current_generation', next_gen, 'generations_count', fmt_u64(m.gens_n + 1))
  commit_pending(pfx, m)
  return ok_reply('OK_TRANSITION', fmt_u64(m.seq + 1))
else
  return err('ERR_STORAGE', 'unknown-lifecycle-mode')
end
