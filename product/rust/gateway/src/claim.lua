-- KEYS: pre-staged guard, token-derived spend. No initialization/fallback here.
-- ARGV: mode, owner, generation, policy, Redis run_id, start, end, host now,
--       nonce expiry, server-derived request deadline.
local mode, owner = ARGV[1], ARGV[2]
local identity = string.match(redis.call('INFO', 'server'), 'run_id:([0-9a-f]+)')
if identity ~= ARGV[5] then return -1 end
if redis.call('HGET', KEYS[1], 'run_id') ~= identity or
   redis.call('HGET', KEYS[1], 'generation') ~= ARGV[3] or
   redis.call('HGET', KEYS[1], 'policy') ~= ARGV[4] or
   redis.call('HGET', KEYS[1], 'start') ~= ARGV[6] or
   redis.call('HGET', KEYS[1], 'end') ~= ARGV[7] then return -1 end
local phase = redis.call('HGET', KEYS[1], 'phase')
local managed = ARGV[11] == 'managed'
if mode == 'attach' then
  if phase ~= 'STAGED' or redis.call('HEXISTS', KEYS[1], 'owner') ~= 0 then return -1 end
else
  local expected = managed and 'ACTIVE' or 'ATTACHED'
  if mode == 'activate' and managed then expected = 'ATTACHED' end
  if phase ~= expected or redis.call('HGET', KEYS[1], 'owner') ~= owner then return -1 end
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local previous = tonumber(redis.call('HGET', KEYS[1], 'last_now'))
if not previous or now < previous or math.abs(now - tonumber(ARGV[8])) > 1000 then
  redis.call('HSET', KEYS[1], 'phase', 'CLOSED')
  return -1
end
redis.call('HSET', KEYS[1], 'last_now', tostring(now))
if now < tonumber(ARGV[6]) or now >= tonumber(ARGV[7]) then return -2 end
if now >= tonumber(ARGV[10]) then return -1 end
if mode == 'attach' then
  redis.call('HSET', KEYS[1], 'phase', 'ATTACHED', 'owner', owner)
  return 1
end
if managed then
  if mode == 'activate' then
    redis.call('HSET', KEYS[1], 'phase', 'ACTIVE', 'lease_end', tostring(now + 1500))
    return 1
  end
  local lease = tonumber(redis.call('HGET', KEYS[1], 'lease_end'))
  if not lease or now >= lease then
    redis.call('HSET', KEYS[1], 'phase', 'CLOSED')
    return -1
  end
  if mode == 'renew' then
    redis.call('HSET', KEYS[1], 'lease_end', tostring(now + 1500))
    return 1
  end
end
if mode == 'check' then return 1 end
if mode ~= 'claim' then return -1 end
if now >= tonumber(ARGV[9]) then return -2 end
-- Keep spends beyond the full window, never merely the current nonce lifetime.
local result = redis.call('SET', KEYS[2], '1', 'NX', 'PXAT', tonumber(ARGV[7]) + 30000)
if result then return 1 else return 0 end
