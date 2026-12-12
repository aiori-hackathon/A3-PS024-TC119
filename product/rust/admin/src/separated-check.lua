-- Read-only continuity check for private issuer reattachment. Never renews.
local identity=string.match(redis.call('INFO','server'),'run_id:([0-9a-f]+)')
if identity~=ARGV[1] or redis.call('HGET',KEYS[1],'run_id')~=identity or
 redis.call('HGET',KEYS[1],'phase')~='ACTIVE' or redis.call('HGET',KEYS[1],'generation')~=ARGV[2] or
 redis.call('HGET',KEYS[1],'policy')~=ARGV[3] or redis.call('HGET',KEYS[1],'coordinator')~=ARGV[4] or
 redis.call('HGET',KEYS[1],'member_a')~=ARGV[5] or redis.call('HGET',KEYS[1],'member_b')~=ARGV[6] then return 0 end
local t=redis.call('TIME');local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local last=tonumber(redis.call('HGET',KEYS[1],'last_now'))
if not last or now<last or math.abs(now-tonumber(ARGV[7]))>1000 then return 0 end
for _,name in ipairs({'coordinator_end','a_end','b_end','end'}) do
 local expiry=tonumber(redis.call('HGET',KEYS[1],name));if not expiry or now>=expiry then return 0 end
end
return 1
