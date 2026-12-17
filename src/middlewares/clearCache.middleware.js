import redisClient from '../redis/redis.client.js'
import logger from '../services/logger.js'

const invalidateByPattern = async (patternTemplate, req) => {
  if (!redisClient.isReady) return

  const resolvedPattern =
    typeof patternTemplate === 'function'
      ? patternTemplate(req)
      : patternTemplate

  const sanitizedPattern = String(resolvedPattern || '').trim()
  if (!sanitizedPattern) return

  const matchPattern = `*${sanitizedPattern}*`
  const keys = []

  for await (const key of redisClient.scanIterator({
    MATCH: matchPattern,
    COUNT: 200,
  })) {
    if (key) {
      keys.push(typeof key === 'string' ? key : String(key))
    }
  }

  if (keys.length > 0) {
    await redisClient.del(keys)
  }

  logger.info({
    message:
      keys.length > 0
        ? `Cache invalidated immediately for pattern: ${sanitizedPattern}`
        : `No cache keys matched pattern: ${sanitizedPattern}`,
    count: keys.length,
    url: req.originalUrl,
  })
}

export const clearCache = (patternTemplate) => {
  return (req, res, next) => {
    const originalJson = res.json.bind(res)
    const originalSend = res.send.bind(res)
    let cleared = false

    const runInvalidation = async () => {
      if (cleared) return
      cleared = true

      if (res.statusCode >= 200 && res.statusCode < 300) {
        try {
          await invalidateByPattern(patternTemplate, req)
        } catch (error) {
          logger.error({
            message: `Failed to clear cache for pattern: ${patternTemplate}`,
            error: error?.message || error,
          })
        }
      }
    }

    res.json = async (body) => {
      await runInvalidation()
      return originalJson(body)
    }

    res.send = async (body) => {
      await runInvalidation()
      return originalSend(body)
    }

    next()
  }
}
