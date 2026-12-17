import crypto from 'node:crypto'
import redisClient from '../redis/redis.client.js'
import logger from '../services/logger.js'

const buildCacheKey = (req) => {
  const userId = req.user?._id || req.user?.userId || 'public'
  const bodyHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(req.body || {}))
    .digest('hex')

  return `cache:${userId}:${req.originalUrl}:${bodyHash}`
}

export const cache = (durationInSeconds = 3600) => {
  return async (req, res, next) => {
    if (req.method !== 'GET' || !redisClient.isReady) {
      return next()
    }

    if (req.headers['cache-control'] === 'no-cache') {
      res.setHeader('X-Cache', 'BYPASS')
      return next()
    }

    try {
      const key = buildCacheKey(req)
      const cachedResponse = await redisClient.get(key)

      if (cachedResponse) {
        const { statusCode, body } = JSON.parse(cachedResponse)
        res.setHeader('X-Cache', 'HIT')
        return res.status(statusCode).json(body)
      }

      res.setHeader('X-Cache', 'MISS')

      const originalJson = res.json.bind(res)
      const originalSend = res.send.bind(res)
      let isCached = false

      const persistCache = (body) => {
        if (isCached || !redisClient.isReady) return
        if (res.statusCode < 200 || res.statusCode >= 300) return

        isCached = true

        let parsedBody = body
        if (typeof body === 'string') {
          try {
            parsedBody = JSON.parse(body)
          } catch {
            parsedBody = body
          }
        }

        const payload = JSON.stringify({
          statusCode: res.statusCode,
          body: parsedBody,
        })

        redisClient.setEx(key, durationInSeconds, payload).catch((error) => {
          logger.error({
            message: 'Redis cache set error',
            key,
            error: error?.message || error,
          })
        })
      }

      res.json = (body) => {
        persistCache(body)
        return originalJson(body)
      }

      res.send = (body) => {
        persistCache(body)
        return originalSend(body)
      }

      return next()
    } catch (error) {
      logger.error({
        message: 'Cache middleware error',
        error: error?.message || error,
      })
      return next()
    }
  }
}
