-- Per-generation bounded grant, index, operation, and allocation reconciliation
local pfx = ARGV[1]
local exp_run_id = ARGV[2]
local exp_dep = ARGV[3]
local exp_lineage = ARGV[4]
local exp_service = ARGV[5]
local now_s = ARGV[6]

local m, merr = load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_s)
if not m then
  return merr
end

local seen_ops = 0
local alloc_sums = {}
for _, gid in ipairs(redis.call('SMEMBERS', k(pfx, 'generations'))) do
  local gset = k(pfx, 'idx:grants_by_gen:' .. gid)
  if rtype(gset) == 'set' then
    for _, grant_id in ipairs(redis.call('SMEMBERS', gset)) do
      if not is_hex(grant_id, 32) or rtype(k(pfx, 'grant:' .. grant_id)) ~= 'hash' then
        return err('ERR_STORAGE', 'missing-or-corrupt-grant')
      end
      local gv = redis.call(
        'HMGET', k(pfx, 'grant:' .. grant_id),
        'registration_id', 'operation_id', 'voucher_commitment', 'service_id',
        'epoch_id', 'principal', 'generation_id', 'expires_ms', 'count', 'state', 'ack_json', 'descriptor_json', 'grant_mode'
      )
      local reg_id, op_id, vcomm, svc, ep_id, prin, g_gen, exp_ms, cnt_s, gst, ack_j, desc_j, gmode =
        gv[1], gv[2], gv[3], gv[4], gv[5], gv[6], gv[7], gv[8], gv[9], gv[10], gv[11], gv[12], gv[13]
      local cnt = parse_u64(cnt_s)
      local exp_ms_n = parse_u64(exp_ms)
      if (gmode ~= 'batch_bound' and gmode ~= 'voucher_unbound') or not is_hex(reg_id, 32) or not is_hex(vcomm, 64) or svc ~= exp_service or
         not is_hex(ep_id, 64) or not is_hex(prin, 32) or g_gen ~= gid or not cnt or cnt < 1 or cnt > 64 or
         not exp_ms_n or type(ack_j) ~= 'string' or #ack_j == 0 or type(desc_j) ~= 'string' or #desc_j == 0 then
        return err('ERR_STORAGE', 'corrupt-grant-fields')
      end
      local expect_unbound_op = (gmode == 'voucher_unbound' and gst == 'REGISTERED')
      if expect_unbound_op then
        if op_id ~= '' then
          return err('ERR_STORAGE', 'unbound-grant-has-op-id')
        end
      elseif not is_hex(op_id, 32) then
        return err('ERR_STORAGE', 'corrupt-grant-op-id')
      end
      if rtype(k(pfx, 'epoch:' .. ep_id)) ~= 'hash' then
        return err('ERR_STORAGE', 'dangling-grant-epoch')
      end
      if rtype(k(pfx, 'idx:reg:' .. reg_id)) ~= 'string' or redis.call('GET', k(pfx, 'idx:reg:' .. reg_id)) ~= grant_id or
         rtype(k(pfx, 'idx:vcomm:' .. vcomm)) ~= 'string' or redis.call('GET', k(pfx, 'idx:vcomm:' .. vcomm)) ~= grant_id then
        return err('ERR_STORAGE', 'grant-index-mismatch')
      end
      if not expect_unbound_op then
        if rtype(k(pfx, 'idx:op:' .. op_id)) ~= 'string' or redis.call('GET', k(pfx, 'idx:op:' .. op_id)) ~= grant_id then
          return err('ERR_STORAGE', 'grant-op-index-mismatch')
        end
      end
      local ag_key = k(pfx, 'alloc_grants:' .. ep_id .. ':' .. prin)
      if rtype(ag_key) ~= 'set' or redis.call('SISMEMBER', ag_key, grant_id) ~= 1 then
        return err('ERR_STORAGE', 'alloc-grants-set-mismatch')
      end
      local zscore = redis.call('ZSCORE', k(pfx, 'idx:grants_by_expiry'), grant_id)
      if not zscore or parse_u64(string.format('%.0f', tonumber(zscore))) ~= exp_ms_n then
        return err('ERR_STORAGE', 'expiry-zset-score-mismatch')
      end
      local ak = ep_id .. ':' .. prin
      if not alloc_sums[ak] then
        alloc_sums[ak] = { epoch_id = ep_id, principal = prin, allocated = 0, reserved = 0, pending = 0, count = 0 }
      end
      alloc_sums[ak].allocated = alloc_sums[ak].allocated + cnt
      alloc_sums[ak].count = alloc_sums[ak].count + 1
      local op_type = rtype(k(pfx, 'op:' .. grant_id))
      if gst == 'REGISTERED' then
        if op_type ~= 'none' then
          return err('ERR_STORAGE', 'registered-grant-has-op')
        end
      elseif gst == 'RESERVED' then
        if op_type ~= 'hash' then
          return err('ERR_STORAGE', 'reserved-grant-missing-op')
        end
        seen_ops = seen_ops + 1
        alloc_sums[ak].reserved = alloc_sums[ak].reserved + cnt
        local ov = redis.call('HMGET', k(pfx, 'op:' .. grant_id), 'operation_id', 'state', 'response_json', 'response_digest', 'completed_at_ms', 'requests_json', 'operation_digest')
        if ov[1] ~= op_id or type(ov[6]) ~= 'string' or not is_hex(ov[7], 64) then
          return err('ERR_STORAGE', 'corrupt-op-fields')
        end
        if ov[2] == 'RESERVED' then
          if ov[3] ~= '' or ov[4] ~= '' or ov[5] ~= '' then
            return err('ERR_STORAGE', 'reserved-op-has-response')
          end
          alloc_sums[ak].pending = alloc_sums[ak].pending + cnt
        elseif ov[2] == 'COMPLETED' then
          if type(ov[3]) ~= 'string' or #ov[3] == 0 or not is_hex(ov[4], 64) or not parse_u64(ov[5]) then
            return err('ERR_STORAGE', 'completed-op-missing-response')
          end
        else
          return err('ERR_STORAGE', 'invalid-op-state')
        end
      else
        return err('ERR_STORAGE', 'invalid-grant-state')
      end
    end
  end
end

if seen_ops ~= m.ops_n then
  return err('ERR_STORAGE', 'operations-count-mismatch')
end

for _, row in pairs(alloc_sums) do
  local akey = k(pfx, 'alloc:' .. row.epoch_id .. ':' .. row.principal)
  if rtype(akey) ~= 'hash' then
    return err('ERR_STORAGE', 'missing-allocation-hash')
  end
  local av = redis.call('HMGET', akey, 'allocated', 'reserved', 'pending_op_tokens', 'quota')
  local al, rs, po, qt = parse_u64(av[1]), parse_u64(av[2]), parse_u64(av[3]), parse_u64(av[4])
  local ep_qt = parse_u64(redis.call('HGET', k(pfx, 'epoch:' .. row.epoch_id), 'quota'))
  if not al or not rs or not po or not qt or not ep_qt or qt ~= ep_qt or al > qt or
     al ~= row.allocated or rs ~= row.reserved or po ~= row.pending then
    return err('ERR_STORAGE', 'allocation-sum-mismatch')
  end
  if redis.call('SCARD', k(pfx, 'alloc_grants:' .. row.epoch_id .. ':' .. row.principal)) ~= row.count then
    return err('ERR_STORAGE', 'alloc-grants-card-mismatch')
  end
end

clock_advance_if_needed(pfx, m)
local new_seq = m.now > m.last_now and (m.seq + 1) or m.seq
return ok_reply('OK_RECONCILED', fmt_u64(seen_ops), fmt_u64(new_seq))
