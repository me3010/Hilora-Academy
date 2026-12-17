import { rateLimit } from 'express-rate-limit'
import { RedisStore } from 'rate-limit-redis'
import redisClient from '../redis/redis.client.js'
import logger from '../services/logger.js'

const WINDOW_MS = 15 * 60 * 1000
const fallbackMap = new Map()

const hitFallback = (key) => {
  const now = Date.now()
  const item = fallbackMap.get(key)
  if (!item || now > item.resetAt) {
    const resetAt = now + WINDOW_MS
    fallbackMap.set(key, { count: 1, resetAt })
    return [1, resetAt - now]
  }
  item.count += 1
  return [item.count, Math.max(0, item.resetAt - now)]
}

const extractKey = (args) => {
  const cmd = String(args?.[0] || '').toUpperCase()
  if (cmd === 'EVALSHA' || cmd === 'EVAL') {
    return args[3] || 'default'
  }
  return args[1] || 'default'
}

export const authLimiter = rateLimit({
  store: new RedisStore({
    sendCommand: async (...args) => {
      const cmd = String(args?.[0] || '').toUpperCase()

      if (!redisClient.isReady) {
        return hitFallback(extractKey(args))
      }

      try {
        return await redisClient.sendCommand(args)
      } catch (err) {
        logger.warn({
          message: 'Rate limiter fallback used after Redis error',
          cmd,
          error: err?.message || err,
        })
        return hitFallback(extractKey(args))
      }
    },
    prefix: 'rl:auth:',
  }),
  windowMs: WINDOW_MS,
  max: 5,
  message: {
    success: false,
    message: 'Too many attempts. Please try again in 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
})
