local MAX_SAFE = 9007199254740991
local MAX_GRANTS = 10000
local MAX_GENERATIONS = 256

local function k(pfx, s)
  return pfx .. ':' .. s
end

local function err(code, detail)
  return { code, detail or '' }
end

local function ok_reply(code, a, b, c)
  return { code, a or '', b or '', c or '' }
end

local function is_hex(s, n)
  return type(s) == 'string' and #s == n and string.match(s, '^[0-9a-f]+$') ~= nil
end

local function parse_u64(s)
  if type(s) ~= 'string' or (s ~= '0' and string.match(s, '^[1-9][0-9]*$') == nil) then
    return nil
  end
  local n = tonumber(s)
  if not n or n < 0 or n > MAX_SAFE or string.format('%.0f', n) ~= s then
    return nil
  end
  return n
end

local function fmt_u64(n)
  return string.format('%.0f', n)
end

local function rtype(key)
  return redis.call('TYPE', key).ok
end

local function server_run_id()
  return string.match(redis.call('INFO', 'server'), 'run_id:([0-9a-f]+)')
end

local function load_verified_meta(pfx, exp_run_id, exp_dep, exp_lineage, now_str)
  if rtype(k(pfx, 'pending_mutation')) ~= 'none' then
    return nil, err('ERR_STORAGE', 'pending-mutation-present')
  end
  if rtype(k(pfx, 'meta')) ~= 'hash' or rtype(k(pfx, 'epochs')) ~= 'set' or rtype(k(pfx, 'generations')) ~= 'set' then
    return nil, err('ERR_STORAGE', 'missing-or-invalid-core-type')
  end
  local idx_exp_type = rtype(k(pfx, 'idx:grants_by_expiry'))
  if idx_exp_type ~= 'none' and idx_exp_type ~= 'zset' then
    return nil, err('ERR_STORAGE', 'invalid-expiry-index-type')
  end
  local vals = redis.call(
    'HMGET', k(pfx, 'meta'),
    'schema_version', 'format_version', 'service_id', 'deployment_id',
    'store_lineage', 'redis_run_id', 'current_generation', 'last_now_ms',
    'faulted', 'retired_under_fault', 'separated', 'write_seq',
    'epochs_count', 'generations_count', 'grants_count', 'operations_count'
  )
  local m = {
    schema_version = vals[1],
    format_version = vals[2],
    service_id = vals[3],
    deployment_id = vals[4],
    store_lineage = vals[5],
    redis_run_id = vals[6],
    current_generation = vals[7],
    last_now_ms = vals[8],
    faulted = vals[9],
    retired_under_fault = vals[10],
    separated = vals[11],
    write_seq = vals[12],
    epochs_count = vals[13],
    generations_count = vals[14],
    grants_count = vals[15],
    operations_count = vals[16],
  }
  local actual_run = server_run_id()
  if not actual_run or actual_run ~= exp_run_id or m.redis_run_id ~= exp_run_id then
    return nil, err('ERR_STORAGE', 'run-id-mismatch')
  end
  if m.schema_version ~= '1' or m.deployment_id ~= exp_dep or m.store_lineage ~= exp_lineage then
    return nil, err('ERR_STORAGE', 'lineage-mismatch')
  end
  if m.faulted == '1' then
    return nil, err('ERR_FAULTED', 'store-faulted')
  end
  if m.faulted ~= '0' or m.retired_under_fault ~= '0' then
    return nil, err('ERR_STORAGE', 'invalid-fault-flag')
  end
  local last_now = parse_u64(m.last_now_ms)
  local now = parse_u64(now_str)
  local seq = parse_u64(m.write_seq)
  local grants_n = parse_u64(m.grants_count)
  local gens_n = parse_u64(m.generations_count)
  local epochs_n = parse_u64(m.epochs_count)
  local ops_n = parse_u64(m.operations_count)
  if not last_now or not now or not seq or seq < 1 or not grants_n or not gens_n or not epochs_n or not ops_n then
    return nil, err('ERR_STORAGE', 'corrupt-meta-counters')
  end
  if seq >= MAX_SAFE then
    return nil, err('ERR_UNSAFE_CLOCK', 'write-seq-overflow')
  end
  if now < last_now then
    redis.call('HSET', k(pfx, 'meta'), 'faulted', '1', 'write_seq', fmt_u64(seq + 1))
    return nil, err('ERR_UNSAFE_CLOCK', 'clock-regressed')
  end
  m.last_now = last_now
  m.now = now
  m.seq = seq
  m.grants_n = grants_n
  m.gens_n = gens_n
  m.epochs_n = epochs_n
  m.ops_n = ops_n
  return m, nil
end

local function clock_advance_if_needed(pfx, m)
  if m.now > m.last_now then
    redis.call('HSET', k(pfx, 'meta'), 'last_now_ms', fmt_u64(m.now), 'write_seq', fmt_u64(m.seq + 1))
  end
end

local function begin_pending(pfx, op_name, m, gen_id)
  redis.call(
    'HSET', k(pfx, 'pending_mutation'),
    'op_name', op_name,
    'target_seq', fmt_u64(m.seq + 1),
    'owner_boot', 'single',
    'generation_id', gen_id,
    'started_now_ms', fmt_u64(m.now)
  )
end

local function commit_pending(pfx, m)
  redis.call('HSET', k(pfx, 'meta'), 'last_now_ms', fmt_u64(m.now), 'write_seq', fmt_u64(m.seq + 1))
  redis.call('DEL', k(pfx, 'pending_mutation'))
end
