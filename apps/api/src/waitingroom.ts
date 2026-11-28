import { createHmac, timingSafeEqual } from 'node:crypto';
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
const SECRET = process.env.WR_SECRET ?? 'dev-secret-change-me'; // set a real one outside local testing
export const waitingRoomOn = process.env.WAITING_ROOM === 'on';

function sign(ticket: number): string {
  return createHmac('sha256', SECRET).update(String(ticket)).digest('hex').slice(0, 32);
}

export function makeToken(ticket: number): string {
  return `${ticket}.${sign(ticket)}`;
}

// Returns the ticket number if the token is genuine, otherwise null.
export function parseToken(token: unknown): number | null {
  if (typeof token !== 'string') return null;
  const [t, sig] = token.split('.');
  const ticket = Number(t);
  if (!Number.isInteger(ticket) || ticket < 1 || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(ticket));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return ticket;
}

export async function join(): Promise<string> {
  const ticket: number = await (redis as any).wrJoin('wr:head', 'wr:tail', 'wr:last');
  return makeToken(ticket);
}

export async function advance(): Promise<number> {
  return (redis as any).wrAdvance('wr:head', 'wr:tail', 'wr:last', RATE);
}

// For the status endpoint: genuine token and its turn has come.
export async function isAdmitted(token: unknown): Promise<boolean> {
  const ticket = parseToken(token);
  if (ticket === null) return false;
  return ticket <= (await advance());
}

// For /buy: admitted, and the ticket is used by one idempotency key only.
// A retry with the same key is fine. A different key on the same ticket is refused.
export async function admit(token: unknown, idempotencyKey: string): Promise<boolean> {
  const ticket = parseToken(token);
  if (ticket === null) return false;
  if (ticket > (await advance())) return false;
  const claimed = await redis.set(`wr:used:${ticket}`, idempotencyKey, 'EX', 3600, 'NX');
  if (claimed === 'OK') return true;
  return (await redis.get(`wr:used:${ticket}`)) === idempotencyKey;
}