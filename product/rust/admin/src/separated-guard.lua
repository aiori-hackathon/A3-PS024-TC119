-- Coordinator-only internal operation; all Redis-capable roles are trusted.
local mode=ARGV[1];local identity=string.match(redis.call('INFO','server'),'run_id:([0-9a-f]+)')
if identity~=ARGV[5] then return 0 end
local t=redis.call('TIME');local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
if mode=='stage' then
 if redis.call('EXISTS',KEYS[1])~=0 then return 0 end
 redis.call('HSET',KEYS[1],'phase','STAGED','generation',ARGV[2],'policy',ARGV[3],'coordinator',ARGV[4],
  'run_id',ARGV[5],'member_a',ARGV[6],'member_b',ARGV[7],'start',ARGV[8],'end',ARGV[9],'last_now',tostring(now),'sequence','0')
 return 1
end
if redis.call('HGET',KEYS[1],'generation')~=ARGV[2] or redis.call('HGET',KEYS[1],'policy')~=ARGV[3] or
 redis.call('HGET',KEYS[1],'coordinator')~=ARGV[4] or redis.call('HGET',KEYS[1],'run_id')~=identity or
 redis.call('HGET',KEYS[1],'member_a')~=ARGV[6] or redis.call('HGET',KEYS[1],'member_b')~=ARGV[7] then return 0 end
if mode=='close' then redis.call('HSET',KEYS[1],'phase','CLOSED');return 1 end
local phase=redis.call('HGET',KEYS[1],'phase')
if (mode=='activate' and phase~='STAGED') or (mode=='renew' and phase~='ACTIVE') then return 0 end
if mode~='activate' and mode~='renew' then return 0 end
local previous=tonumber(redis.call('HGET',KEYS[1],'last_now'))
if not previous or now<previous or math.abs(now-tonumber(ARGV[10]))>1000 or now<tonumber(ARGV[8]) or now>=tonumber(ARGV[9]) then
 redis.call('HSET',KEYS[1],'phase','CLOSED');return 0 end
if mode=='renew' then
 for _,field in ipairs({'coordinator_end','a_end','b_end'}) do
  local expiry=tonumber(redis.call('HGET',KEYS[1],field))
  if not expiry or now>=expiry then redis.call('HSET',KEYS[1],'phase','CLOSED');return 0 end
 end
end
local deadline=tonumber(ARGV[11]);local seq=tonumber(ARGV[12]);local oldseq=tonumber(redis.call('HGET',KEYS[1],'sequence'))
if not deadline or deadline<=now or deadline>now+1500 or not seq or not oldseq or seq<=oldseq then return 0 end
redis.call('HSET',KEYS[1],'phase','ACTIVE','last_now',tostring(now),'sequence',ARGV[12],
 'coordinator_end',ARGV[11],'a_end',ARGV[11],'b_end',ARGV[11]);return 1
