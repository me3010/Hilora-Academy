import jwt from 'jsonwebtoken'
import environment from '../config/environment.js'
import { User } from '../models/index.js'
import redisClient from '../redis/redis.client.js'

const reject = (next, message) => {
  return next(new Error(`Authentication error: ${message}`))
}

export const socketAuth = async (socket, next) => {
  try {
    const authHeader =
      socket.handshake.headers?.authorization ||
      socket.handshake.headers?.Authorization

    const bearerToken =
      typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : null

    const token = socket.handshake.auth?.token || bearerToken

    if (!token || typeof token !== 'string') {
      return reject(next, 'Access token is required.')
    }

    let decoded

    try {
      decoded = jwt.verify(token, environment.auth.jwtAccessSecret, {
        algorithms: ['HS256'],
      })
    } catch {
      return reject(next, 'Access token is invalid or expired.')
    }

    const userId = decoded?._id
    const sessionId = decoded?.sessionId

    if (!userId || !sessionId) {
      return reject(next, 'Invalid token payload.')
    }

     if (!redisClient.isReady) {
      return reject(next, 'Session service is temporarily unavailable.')
    }

    const sessionString = await redisClient.get(`rt:${sessionId}`)

    if (!sessionString) {
      return reject(next, 'Session expired or revoked.')
    }

    let session

    try {
      session = JSON.parse(sessionString)
    } catch {
      return reject(next, 'Invalid session data.')
    }

    if (
      session.sessionId !== sessionId ||
      String(session.userId) !== String(userId)
    ) {
      return reject(next, 'Session identity mismatch.')
    }

    if (session.isActive === false) {
      return reject(next, 'Session is deactivated.')
    }

    const user = await User.findById(userId)
      .select('_id fullName email role status passwordChangedAt')
      .lean()
      .exec()

    if (user?.status !== 'active') {
      return reject(next, 'Account is inactive or restricted.')
    }

    if (
      user.passwordChangedAt &&
      decoded.iat <
        Math.floor(new Date(user.passwordChangedAt).getTime() / 1000)
    ) {
      return reject(next, 'Password changed. Please log in again.')
    }

    socket.user = {
      _id: String(user._id),
      userId: String(user._id),
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      sessionId,
    }

    return next()
  } catch (error) {
    return next(
      new Error(
        error?.message === 'WRONGTYPE'
          ? 'Authentication error: Invalid session.'
          : 'Authentication error: Authentication service unavailable.',
      ),
    )
  }
}
