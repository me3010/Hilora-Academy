import { URL } from 'node:url'
import { createClient } from 'redis'
import environment from '../config/environment.js'
import logger from '../services/logger.js'

const buildBullMqConnection = (redisUrl) => {
  if (!redisUrl) {
    throw new Error('REDIS_URL is missing in environment.')
  }

  const parsed = new URL(redisUrl)
  const isTls = parsed.protocol === 'rediss:'

  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    ...(parsed.username
      ? { username: decodeURIComponent(parsed.username) }
      : {}),
    ...(parsed.password
      ? { password: decodeURIComponent(parsed.password) }
      : {}),
    ...(isTls ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  }
}

/////////////////////////////////////////////////////////////////////

const redisClient = createClient({
  url: environment.redisUrl,
  commandsQueueMaxLength: 1000,
  socket: {
    connectTimeout: 15000,
    keepAlive: true,
    reconnectStrategy: (retries) => {
      if (retries > 8) {
        return new Error('Redis max retries reached')
      }
      return Math.min(retries * 200, 3000)
    },
  },
})

redisClient.on('error', (error) => {
  const msg = String(error?.message || '')
  if (!msg || error?.code === 'ECONNREFUSED') {
    return
  }
  if (
    msg.includes('Command timed out after') &&
    msg.includes('waiting to be sent')
  ) {
    logger.warn({
      message: 'Transient Redis command queue timeout during startup',
      error: msg,
    })
    return
  }

  logger.error({
    message: 'Redis connection error',
    error: msg,
  })
})

redisClient.on('connect', () => {
  logger.info('Redis socket connected')
})

redisClient.on('ready', () => {
  logger.info('Redis client ready for commands')
})

redisClient.on('end', () => {
  logger.warn('Redis connection lost. Client will attempt to auto-reconnect...')
})

/////////////////////////////////////////////////////////////////////
export const connectRedis = async () => {
  if (redisClient.isReady) {
    return redisClient
  }

  if (redisClient.isOpen) {
    await new Promise((resolve) => redisClient.once('ready', resolve))
    return redisClient
  }

  try {
    await redisClient.connect()
    logger.info('Redis connected successfully')
    return redisClient
  } catch (error) {
    logger.error({
      message: 'Redis connection failed',
      error: error?.message || error,
    })
    throw error
  }
}

/////////////////////////////////////////////////////////////////////
export const disconnectRedis = async () => {
  if (!redisClient.isOpen) {
    return
  }

  try {
    await redisClient.quit()
    logger.info('Redis disconnected gracefully.')
  } catch (error) {
    logger.error({
      message: 'Redis disconnection error',
      error: error?.message || error,
    })
  }
}

export const redisConnection = buildBullMqConnection(environment.redisUrl)

export default redisClient
