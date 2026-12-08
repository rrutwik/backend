import Redis from "ioredis";
import { LRUCache } from "lru-cache";
import { logger } from "./utils/logger";
import { env } from "./env";

export type CacheKey = string;

export interface CacheOptions {
  ttl?: number; // ms
  max?: number; // max in-memory items
}

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_MAX_ITEMS = 1000;
// With Redis down a command fails after these, instead of holding its request until Redis returns.
const MAX_RETRIES_PER_COMMAND = 3;
const COMMAND_TIMEOUT_MS = 5000;
// Counts up and starts the expiry with the first use, in one step.
const COUNT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return count`;

class HybridCache {
  private memoryCache: LRUCache<CacheKey, unknown>;
  private redis: Redis;

  constructor(redisUrl = "redis://127.0.0.1:6379", options?: CacheOptions) {
    this.memoryCache = new LRUCache<CacheKey, unknown>({
      ttl: options?.ttl ?? DEFAULT_TTL_MS,
      max: options?.max ?? DEFAULT_MAX_ITEMS,
      allowStale: false,
      updateAgeOnGet: false,
      updateAgeOnHas: false,
    });

    this.redis = new Redis(redisUrl, {
      db: 0,
      keyPrefix: "backend_redis_cache:",
      maxRetriesPerRequest: MAX_RETRIES_PER_COMMAND,
      commandTimeout: COMMAND_TIMEOUT_MS,
      enableReadyCheck: true,
    });
  }

  public async get<T = unknown>(key: CacheKey): Promise<T | undefined> {
    const memHit = this.memoryCache.get(key) as T | undefined;
    if (memHit !== undefined) {
      logger.debug(`Memory Cache get for key: ${key}`);
      return memHit;
    }

    const redisValue = await this.redis.get(key);
    if (redisValue) {
      logger.debug(`Redis Cache hit for key: ${key}`);
      const parsed = JSON.parse(redisValue) as T;
      this.memoryCache.set(key, parsed); // populate memory cache
      return parsed;
    }

    logger.debug(`Redis Cache miss for key: ${key}`);

    return undefined;
  }

  public async set<T = unknown>(key: CacheKey, value: T, ttlMs?: number): Promise<void> {
    this.memoryCache.set(key, value, { ttl: ttlMs });
    logger.debug(`Memory Cache set for key: ${key}`);

    const data = JSON.stringify(value);
    logger.debug(`Redis Cache set for key: ${key}`);
    if (ttlMs && ttlMs > 0) {
      await this.redis.set(key, data, "PX", ttlMs);
    } else {
      await this.redis.set(key, data);
    }
  }

  // The "shared" pair skips the in-memory layer. Use it for anything that must change or disappear on
  // every PM2 instance at once (sessions, credits): del() only clears this process's memory.
  public async getShared<T = unknown>(key: CacheKey): Promise<T | undefined> {
    const value = await this.redis.get(key);
    return value ? (JSON.parse(value) as T) : undefined;
  }

  public async setShared<T = unknown>(key: CacheKey, value: T, ttlMs: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), "PX", ttlMs);
  }

  // Adds one to a counter that disappears windowMs after its first use. Returns the new count.
  public async increment(key: CacheKey, windowMs: number): Promise<number> {
    return Number(await this.redis.eval(COUNT_SCRIPT, 1, key, windowMs));
  }

  public async del(key: CacheKey): Promise<void> {
    this.memoryCache.delete(key);
    await this.redis.del(key);
  }

  public async clear(): Promise<void> {
    this.memoryCache.clear();
    await this.redis.flushdb();
  }

  // Wrap helper (first check memory, then Redis, then call factory)
  public async wrap<T>(key: CacheKey, factory: () => Promise<T>, ttlMs?: number): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) return cached;

    const value = await factory();
    await this.set(key, value, ttlMs);
    return value;
  }

  public async testConnection(): Promise<boolean> {
    try {
      const pong = await this.redis.ping();
      return pong === "PONG";
    } catch (err) {
      console.error("Redis connection failed:", err);
      return false;
    }
  }
}

// Default singleton
export const cache = new HybridCache(env.REDIS_URL, {});
export default HybridCache;
