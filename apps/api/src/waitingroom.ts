import { redis } from './redis';

// Move "head" (highest admitted ticket) forward based on elapsed time. Never passes "tail".
const ADVANCE_LUA = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local head = tonumber(redis.call('GET', KEYS[1]) or '0')
local tail = tonumber(redis.call('GET', KEYS[2]) or '0')
local last = tonumber(redis.call('GET', KEYS[3]) or '0')
local rate = tonumber(ARGV[1])
if last == 0 then
  redis.call('SET', KEYS[3], now)
  return head
end
local add = math.floor((now - last) * rate / 1000)
if add > 0 then
  head = math.min(head + add, tail)
  redis.call('SET', KEYS[1], head)
  redis.call('SET', KEYS[3], now)
end
if head >= tail then
  redis.call('SET', KEYS[3], now)
end
return head
`;

// Take a ticket. If the line is empty, reset the clock first so idle time is not banked.
const JOIN_LUA = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local head = tonumber(redis.call('GET', KEYS[1]) or '0')
local tail = tonumber(redis.call('GET', KEYS[2]) or '0')
if head >= tail then redis.call('SET', KEYS[3], now) end
return redis.call('INCR', KEYS[2])
`;

redis.defineCommand('wrAdvance', { numberOfKeys: 3, lua: ADVANCE_LUA });
redis.defineCommand('wrJoin', { numberOfKeys: 3, lua: JOIN_LUA });

const RATE = Number(process.env.ADMIT_RATE ?? 500); // users admitted per second
export const waitingRoomOn = process.env.WAITING_ROOM === 'on';

export async function join(): Promise<number> {
  return (redis as any).wrJoin('wr:head', 'wr:tail', 'wr:last');
}

export async function advance(): Promise<number> {
  return (redis as any).wrAdvance('wr:head', 'wr:tail', 'wr:last', RATE);
}

export async function isAdmitted(ticket: number): Promise<boolean> {
  if (!Number.isInteger(ticket) || ticket < 1) return false;
  return ticket <= (await advance());
}