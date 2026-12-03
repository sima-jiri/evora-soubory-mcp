import { kv } from "./kv";

/** Limit volání nástrojů na uživatele: pevné minutové okno (výchozí 60/min, env RATE_LIMIT_PER_MIN). */
export const rateLimitPerMinute = () => {
  const n = Number(process.env.RATE_LIMIT_PER_MIN);
  return Number.isInteger(n) && n > 0 ? n : 60;
};

export async function checkRateLimit(oid: string): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const n = await kv().incr(`rl:${oid}:${minute}`, 120);
  return n <= rateLimitPerMinute();
}
