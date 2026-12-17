import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { User } from '../models/user.model.js'
import { AppError } from '../services/appError.js'
import {
  generateTokenSchema,
  refreshTokenSchema,
} from '../validation/auth.schema.js'
import redisClient from './redis.client.js'

const getRefreshTtl = () => {
  const days = Number(environment.auth.jwtRefreshExpDays)

  if (!Number.isFinite(days) || days <= 0) {
    throw new AppError(
      'Invalid refresh token expiration configuration.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }

  return Math.floor(days * 24 * 60 * 60)
}

const verifyRefreshToken = (token) => {
  try {
    return jwt.verify(token, environment.auth.jwtRefreshSecret, {
      algorithms: ['HS256'],
    })
  } catch {
    throw new AppError(
      'Invalid or expired refresh token.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }
}

export const cleanUpDeadSessions = async (userId) => {
  const userSessionsKey = `user:${userId}:sessions`
  const sessionIds = await redisClient.sMembers(userSessionsKey)

  if (!sessionIds.length) return

  const sessionKeys = sessionIds.map((id) => `rt:${id}`)
  const activeSessions = await redisClient.mGet(sessionKeys)

  const multi = redisClient.multi()

  sessionIds.forEach((sessionId, index) => {
    if (!activeSessions[index]) {
      multi.sRem(userSessionsKey, sessionId)
    }
  })

  await multi.exec()
}

export const generateTokens = async (
  schemaPayload,
  existingSessionId = null,
) => {
  const { value, error } = generateTokenSchema.validate(schemaPayload)

  if (error) {
    throw new AppError(
      `Token data validation failed: ${error.message}`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  const { userId, userRole, ip, userAgent } = value
  const sessionId = existingSessionId || crypto.randomUUID()

  const tokenPayload = {
    _id: String(userId),
    role: userRole,
    sessionId,
  }

  const accessToken = jwt.sign(tokenPayload, environment.auth.jwtAccessSecret, {
    expiresIn: environment.auth.jwtAccessExp,
    algorithm: 'HS256',
  })

  const refreshToken = jwt.sign(
    tokenPayload,
    environment.auth.jwtRefreshSecret,
    {
      expiresIn: `${environment.auth.jwtRefreshExpDays}d`,
      algorithm: 'HS256',
    },
  )

  const ttl = getRefreshTtl()

  const sessionData = JSON.stringify({
    sessionId,
    userId: String(userId),
    userRole,
    ip: ip || null,
    userAgent: userAgent || null,
    refreshToken,
    createdAt: new Date().toISOString(),
  })

  const multi = redisClient.multi()

  multi.setEx(`rt:${sessionId}`, ttl, sessionData)
  multi.sAdd(`user:${userId}:sessions`, sessionId)
  multi.expire(`user:${userId}:sessions`, ttl)

  await multi.exec()
  await cleanUpDeadSessions(userId)

  return {
    accessToken,
    refreshToken,
    sessionId,
  }
}

export const refreshTokens = async (schemaPayload) => {
  const { value, error } = refreshTokenSchema.validate(schemaPayload)

  if (error) {
    throw new AppError(
      `Refresh data validation failed: ${error.message}`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  const { incomingRefreshToken, currentIp, currentUserAgent } = value

  const decoded = verifyRefreshToken(incomingRefreshToken)
  const { sessionId, _id: userId } = decoded

  if (!sessionId || !userId) {
    throw new AppError(
      'Invalid refresh token payload.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  const sessionKey = `rt:${sessionId}`
  const sessionString = await redisClient.get(sessionKey)

  if (!sessionString) {
    throw new AppError(
      'Session expired or revoked. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  let session

  try {
    session = JSON.parse(sessionString)
  } catch {
    await redisClient.unlink(sessionKey)
    await redisClient.sRem(`user:${userId}:sessions`, sessionId)

    throw new AppError(
      'Invalid session data. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  if (
    String(session.userId) !== String(userId) ||
    session.sessionId !== sessionId
  ) {
    throw new AppError(
      'Session does not belong to this user.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  if (session.refreshToken !== incomingRefreshToken) {
     throw new AppError(
      'Refresh token has already been used. Please use the latest token.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  if (
    session.userAgent &&
    currentUserAgent &&
    session.userAgent !== currentUserAgent
  ) {
    await revokeSpecificSession(userId, sessionId)

    throw new AppError(
      'Session device verification failed. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  const user = await User.findById(userId)
    .select('_id role status passwordChangedAt')
    .lean()
    .exec()

  if (user?.status !== 'active') {
    await revokeSpecificSession(userId, sessionId)

    throw new AppError(
      'This account is not allowed to refresh its session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const passwordChangedAt = user.passwordChangedAt
    ? Math.floor(new Date(user.passwordChangedAt).getTime() / 1000)
    : null

  if (passwordChangedAt && decoded.iat < passwordChangedAt) {
    await revokeSpecificSession(userId, sessionId)

    throw new AppError(
      'Password changed. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  const tokenPayload = {
    _id: user._id.toString(),
    role: user.role,
    sessionId,
  }

  const newAccessToken = jwt.sign(
    tokenPayload,
    environment.auth.jwtAccessSecret,
    {
      expiresIn: environment.auth.jwtAccessExp,
      algorithm: 'HS256',
    },
  )

  const newRefreshToken = jwt.sign(
    tokenPayload,
    environment.auth.jwtRefreshSecret,
    {
      expiresIn: `${environment.auth.jwtRefreshExpDays}d`,
      algorithm: 'HS256',
    },
  )

  const ttl = getRefreshTtl()

  const nextSession = JSON.stringify({
    ...session,
    userId: user._id.toString(),
    userRole: user.role,
    ip: currentIp || session.ip || null,
    userAgent: currentUserAgent || session.userAgent || null,
    refreshToken: newRefreshToken,
    lastRefreshedAt: new Date().toISOString(),
  })

   const rotateScript = `
    local current = redis.call('GET', KEYS[1])

    if not current then
      return 0
    end

    local ok, data = pcall(cjson.decode, current)

    if not ok then
      return -2
    end

    if data.refreshToken ~= ARGV[1] then
      return -1
    end

    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
    return 1
  `

  const result = await redisClient.eval(rotateScript, {
    keys: [sessionKey],
    arguments: [incomingRefreshToken, nextSession, String(ttl)],
  })

  if (result !== 1) {
    if (result === -2) {
      await revokeSpecificSession(userId, sessionId)
    }

    throw new AppError(
      'Refresh token is no longer valid. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  }
}

export const revokeSpecificSession = async (userId, sessionId) => {
  if (!sessionId) return false

  const sessionKey = `rt:${sessionId}`
  const sessionString = await redisClient.get(sessionKey)

  if (!sessionString) {
    if (userId) {
      await redisClient.sRem(`user:${userId}:sessions`, sessionId)
    }

    return false
  }

  let session

  try {
    session = JSON.parse(sessionString)
  } catch {
     await redisClient.unlink(sessionKey)

    if (userId) {
      await redisClient.sRem(`user:${userId}:sessions`, sessionId)
    }

    return true
  }

  if (userId && String(session.userId) !== String(userId)) {
    return false
  }

  const multi = redisClient.multi()

  multi.unlink(sessionKey)

  if (session.userId) {
    multi.sRem(`user:${session.userId}:sessions`, sessionId)
  }

  await multi.exec()

  return true
}

export const revokeUserSessions = async (userId) => {
  if (!userId) return

  const userSessionsKey = `user:${userId}:sessions`
  const sessionIds = await redisClient.sMembers(userSessionsKey)

  if (!sessionIds.length) return

  const multi = redisClient.multi()

  for (const sessionId of sessionIds) {
    multi.unlink(`rt:${sessionId}`)
  }

  multi.unlink(userSessionsKey)

  await multi.exec()
}

export const getAllSessions = async (userId) => {
  if (!userId) return []

  const sessionIds = await redisClient.sMembers(`user:${userId}:sessions`)

  if (!sessionIds.length) return []

  const sessionKeys = sessionIds.map((id) => `rt:${id}`)
  const sessionStrings = await redisClient.mGet(sessionKeys)

  const sessions = []

  for (let index = 0; index < sessionStrings.length; index += 1) {
    const data = sessionStrings[index]

    if (!data) continue

    try {
      const parsed = JSON.parse(data)

      if (String(parsed.userId) !== String(userId)) continue

      const { refreshToken: _refreshToken, ...safeSession } = parsed

      sessions.push(safeSession)
    } catch {
       await redisClient.unlink(sessionKeys[index])
      await redisClient.sRem(`user:${userId}:sessions`, sessionIds[index])
    }
  }

  return sessions
}

export const revokeRefreshToken = async (userId, refreshToken) => {
  if (!userId || !refreshToken) return false

  let decoded

  try {
    decoded = verifyRefreshToken(refreshToken)
  } catch {
    return false
  }

  if (!decoded?.sessionId || String(decoded._id) !== String(userId)) {
    return false
  }

  return revokeSpecificSession(userId, decoded.sessionId)
}
