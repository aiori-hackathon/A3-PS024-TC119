-- Fixed two-member authority. No startup, renewal, fallback or membership writes.
local identity=string.match(redis.call('INFO','server'),'run_id:([0-9a-f]+)')
if identity~=ARGV[5] or redis.call('HGET',KEYS[1],'run_id')~=identity or
 redis.call('HGET',KEYS[1],'generation')~=ARGV[3] or redis.call('HGET',KEYS[1],'policy')~=ARGV[4] or
 redis.call('HGET',KEYS[1],'start')~=ARGV[6] or redis.call('HGET',KEYS[1],'end')~=ARGV[7] or
 redis.call('HGET',KEYS[1],'coordinator')~=ARGV[12] or (ARGV[13]~='a' and ARGV[13]~='b') or
 redis.call('HGET',KEYS[1],'member_'..ARGV[13])~=ARGV[2] or redis.call('HGET',KEYS[1],'phase')~='ACTIVE' then return -1 end
local t=redis.call('TIME');local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local previous=tonumber(redis.call('HGET',KEYS[1],'last_now'))
if not previous or now<previous or math.abs(now-tonumber(ARGV[8]))>1000 then
 redis.call('HSET',KEYS[1],'phase','CLOSED');return -1 end
redis.call('HSET',KEYS[1],'last_now',tostring(now))
for _,field in ipairs({'coordinator_end','a_end','b_end'}) do
 local expiry=tonumber(redis.call('HGET',KEYS[1],field))
 if not expiry or now>=expiry then redis.call('HSET',KEYS[1],'phase','CLOSED');return -1 end
end
if now<tonumber(ARGV[6]) or now>=tonumber(ARGV[7]) then return -2 end
if now>=tonumber(ARGV[10]) then return -1 end
if ARGV[1]=='check' then return 1 end
if ARGV[1]~='claim' then return -1 end
if now>=tonumber(ARGV[9]) then return -2 end
local result=redis.call('SET',KEYS[2],'1','NX','PXAT',tonumber(ARGV[7])+30000)
if result then return 1 else return 0 end
