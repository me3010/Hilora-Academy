import { Server } from 'socket.io'
import environment from '../config/environment.js'
import redisClient from '../redis/redis.client.js'

import logger from '../services/logger.js'
import { registerChatHandlers } from './chat.handler.js'
import { socketAuth } from './socketAuth.middleware.js'

let io = null

const normalizeOrigin = (origin) => {
  try {
    return new URL(origin).origin
  } catch {
    return null
  }
}

const getAllowedOrigins = () => {
  const configured = environment.isProduction
    ? environment.prodAllowedOrigins
    : environment.devAllowedOrigins

  return new Set(configured.map(normalizeOrigin).filter(Boolean))
}

export const initSocketServer = async (httpServer) => {
  if (io) {
    return io
  }

  if (!redisClient.isReady) {
    throw new Error('Redis must be ready before initializing Socket.IO.')
  }

  const allowedOrigins = getAllowedOrigins()

  if (environment.isProduction && allowedOrigins.size === 0) {
    throw new Error('Socket.IO requires configured production origins.')
  }

  io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) {
          return callback(null, true)
        }

        const normalized = normalizeOrigin(origin)

        if (normalized && allowedOrigins.has(normalized)) {
          return callback(null, true)
        }

        return callback(new Error('Socket.IO origin not allowed.'))
      },
      methods: ['GET', 'POST'],
      credentials: true,
    },

    transports: ['websocket', 'polling'],
    allowEIO3: false,
    maxHttpBufferSize: 1e6,
    pingTimeout: 20000,
    pingInterval: 25000,
    connectTimeout: 10000,
    serveClient: false,
  })

  io.use(socketAuth)

  io.on('connection', (socket) => {
    const userId = socket.user.userId

    logger.info({
      message: 'Socket connected.',
      userId,
      socketId: socket.id,
    })

    socket.join(`user:${userId}`)

    registerChatHandlers(io, socket)

    socket.on('disconnect', (reason) => {
      logger.info({
        message: 'Socket disconnected.',
        userId,
        socketId: socket.id,
        reason,
      })
    })

    socket.on('error', (error) => {
      logger.error({
        message: 'Socket error.',
        userId,
        socketId: socket.id,
        error: error?.message || String(error),
      })
    })
  })

  logger.info('Socket.IO initialized with authenticated connections.')

  return io
}

export const getIO = () => {
  if (!io) {
    throw new Error('Socket.io not initialized!')
  }

  return io
}

export const closeSocketServer = async () => {
  if (!io) return

  const currentIO = io
  io = null

  await new Promise((resolve) => {
    currentIO.close(() => resolve())
  })

  logger.info('Socket.IO closed.')
}
