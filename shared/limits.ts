export function setting(name:string,fallback:number,min:number) {
  const value=Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value<min || value>2147483647) throw Error('Invalid '+name);
  return value;
}
// Redis TIME is the single clock for all processes. Keep last admission across hour boundaries.
export const admission = `
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
local hour=math.floor(now/3600000)
local state=redis.call('HMGET',KEYS[1],'hour','count','last')
local count=0
if tonumber(state[1])==hour then count=tonumber(state[2]) end
local nextAt=math.max(now,(tonumber(state[3]) or 0)+tonumber(ARGV[1]))
local capped=count>=tonumber(ARGV[2])
if capped then nextAt=math.max(nextAt,(hour+1)*3600000) end
if nextAt==now then
  redis.call('HSET',KEYS[1],'hour',hour,'count',count+1,'last',now)
  redis.call('PEXPIRE',KEYS[1],math.max(7200000,tonumber(ARGV[1])+1))
end
return {nextAt-now,hour,capped and 1 or 0}
`;
export const admissionWithCampaign = `
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
local hour=math.floor(now/3600000)
local function inspect(key, interval, cap)
  local s=redis.call('HMGET',key,'hour','count','last')
  local count=0
  if tonumber(s[1])==hour then count=tonumber(s[2]) end
  local nextAt=math.max(now,(tonumber(s[3]) or 0)+interval)
  local capped=count>=cap
  if capped then nextAt=math.max(nextAt,(hour+1)*3600000) end
  return nextAt,capped,count
end
local senderAt,senderCap,senderCount=inspect(KEYS[1],tonumber(ARGV[1]),tonumber(ARGV[2]))
local campaignAt,campaignCap,campaignCount=inspect(KEYS[2],tonumber(ARGV[3]),tonumber(ARGV[4]))
local nextAt=math.max(senderAt,campaignAt)
if nextAt==now then
  redis.call('HSET',KEYS[1],'hour',hour,'count',senderCount+1,'last',now)
  redis.call('HSET',KEYS[2],'hour',hour,'count',campaignCount+1,'last',now)
  redis.call('PEXPIRE',KEYS[1],math.max(7200000,tonumber(ARGV[1])+1))
  redis.call('PEXPIRE',KEYS[2],math.max(7200000,tonumber(ARGV[3])+1))
end
return {nextAt-now,hour,(senderCap or campaignCap) and 1 or 0}
`;
