import { Redis } from "@upstash/redis";

/**
 * Minimální key-value rozhraní nad Upstash Redis.
 * Bez nastaveného Upstash (lokální vývoj, testy) se použije paměť.
 * V produkci (VERCEL_ENV=production) je Upstash povinný.
 */
export interface KV {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  /** Atomicky přečte a smaže (jednorázové kódy, rotace refresh tokenů). */
  getdel<T>(key: string): Promise<T | null>;
  del(key: string): Promise<void>;
  /** Smaže všechny klíče s daným prefixem (odvolání uživatele). */
  delPrefix(prefix: string): Promise<number>;
  /** Zvýší čítač a vrátí novou hodnotu; při prvním zvýšení nastaví expiraci. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Přidá záznam do streamu a zahodí záznamy starší než minTimestampMs. */
  xadd(stream: string, fields: Record<string, string>, minTimestampMs: number): Promise<void>;
}

class UpstashKV implements KV {
  constructor(private redis: Redis) {}
  async get<T>(key: string) {
    return (await this.redis.get<T>(key)) ?? null;
  }
  async set(key: string, value: unknown, ttlSeconds?: number) {
    if (ttlSeconds) await this.redis.set(key, value, { ex: ttlSeconds });
    else await this.redis.set(key, value);
  }
  async getdel<T>(key: string) {
    return (await this.redis.getdel<T>(key)) ?? null;
  }
  async del(key: string) {
    await this.redis.del(key);
  }
  async delPrefix(prefix: string) {
    let cursor = "0";
    let count = 0;
    do {
      const [next, keys] = await this.redis.scan(cursor, { match: `${prefix}*`, count: 200 });
      cursor = String(next);
      if (keys.length) {
        await this.redis.del(...keys);
        count += keys.length;
      }
    } while (cursor !== "0");
    return count;
  }
  async incr(key: string, ttlSeconds: number) {
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, ttlSeconds);
    return n;
  }
  async xadd(stream: string, fields: Record<string, string>, minTimestampMs: number) {
    await this.redis.xadd(stream, "*", fields, { trim: { type: "MINID", threshold: `${minTimestampMs}-0`, comparison: "~" } });
  }
}

export class MemoryKV implements KV {
  /** Jen pro testy a vývoj. */
  streams = new Map<string, { ts: number; fields: Record<string, string> }[]>();
  async incr(key: string, ttlSeconds: number) {
    const n = ((await this.get<number>(key)) ?? 0) + 1;
    const exp = this.store.get(key)?.exp;
    this.store.set(key, { value: JSON.stringify(n), exp: exp ?? Date.now() + ttlSeconds * 1000 });
    return n;
  }
  async xadd(stream: string, fields: Record<string, string>, minTimestampMs: number) {
    const list = (this.streams.get(stream) ?? []).filter((e) => e.ts >= minTimestampMs);
    list.push({ ts: Date.now(), fields });
    this.streams.set(stream, list);
  }
  private store = new Map<string, { value: string; exp?: number }>();
  private live(key: string) {
    const e = this.store.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return e;
  }
  async get<T>(key: string) {
    const e = this.live(key);
    return e ? (JSON.parse(e.value) as T) : null;
  }
  async set(key: string, value: unknown, ttlSeconds?: number) {
    this.store.set(key, {
      value: JSON.stringify(value),
      exp: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined,
    });
  }
  async getdel<T>(key: string) {
    const v = await this.get<T>(key);
    this.store.delete(key);
    return v;
  }
  async del(key: string) {
    this.store.delete(key);
  }
  async delPrefix(prefix: string) {
    let n = 0;
    for (const k of [...this.store.keys()]) {
      if (k.startsWith(prefix)) {
        this.store.delete(k);
        n++;
      }
    }
    return n;
  }
}

let instance: KV | undefined;

export function kv(): KV {
  if (instance) return instance;
  // Vercel Marketplace (Upstash) nastavuje KV_REST_API_*, ruční nastavení UPSTASH_REDIS_REST_*.
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (url && token) {
    instance = new UpstashKV(new Redis({ url, token }));
  } else if (process.env.VERCEL_ENV === "production") {
    throw new Error("Chybí Upstash Redis (UPSTASH_REDIS_REST_URL / KV_REST_API_URL)");
  } else {
    console.warn("[kv] Upstash není nastavený – používám paměť (jen pro vývoj).");
    instance = new MemoryKV();
  }
  return instance;
}

/** Pro testy. */
export function setKV(k: KV | undefined) {
  instance = k;
}
