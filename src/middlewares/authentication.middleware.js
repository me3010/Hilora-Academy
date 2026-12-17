import jwt from 'jsonwebtoken'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { User } from '../models/user.model.js'
import redisClient from '../redis/redis.client.js'
import { AppError } from '../services/appError.js'

const unauthorized = (message) =>
  new AppError(message, HTTP_STATUS.UNAUTHORIZED)

export const authenticate = async (req, _res, next) => {
  try {
    const authHeader = req.headers.authorization

    if (!authHeader) {
      return next(unauthorized('Not authenticated. Please log in.'))
    }

    const parts = authHeader.trim().split(/\s+/)

    if (
      parts.length !== 2 ||
      parts[0].toLowerCase() !== 'bearer' ||
      !parts[1]
    ) {
      return next(unauthorized('Invalid Authorization header.'))
    }

    let decoded

    try {
      decoded = jwt.verify(parts[1], environment.auth.jwtAccessSecret, {
        algorithms: ['HS256'],
      })
    } catch {
      return next(unauthorized('Invalid or expired access token.'))
    }

    const tokenUserId = decoded?._id
    const sessionId = decoded?.sessionId

    if (!tokenUserId || !sessionId) {
      return next(unauthorized('Invalid access token payload.'))
    }

    const sessionString = await redisClient.get(`rt:${sessionId}`)

    if (!sessionString) {
      return next(
        unauthorized('Session expired or revoked. Please log in again.'),
      )
    }

    let session

    try {
      session = JSON.parse(sessionString)
    } catch {
      return next(unauthorized('Invalid session data.'))
    }

    if (
      String(session.userId) !== String(tokenUserId) ||
      session.sessionId !== sessionId
    ) {
      return next(unauthorized('Session does not match access token.'))
    }

    if (session.isActive === false) {
      return next(unauthorized('This session has been deactivated.'))
    }

    const currentUser = await User.findById(tokenUserId)
      .select('_id fullName email role status passwordChangedAt')
      .lean()
      .exec()

    if (!currentUser) {
      return next(unauthorized('User no longer exists.'))
    }

    if (currentUser.status === 'pending_approval') {
      return next(
        new AppError(
          'Your account is pending admin approval.',
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    if (currentUser.status !== 'active') {
      return next(
        new AppError(
          `Your account is ${currentUser.status}. Access denied.`,
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    if (
      currentUser.passwordChangedAt &&
      decoded.iat <
        Math.floor(new Date(currentUser.passwordChangedAt).getTime() / 1000)
    ) {
      return next(unauthorized('Password changed. Please log in again.'))
    }

    req.user = {
      _id: currentUser._id.toString(),
      fullName: currentUser.fullName,
      email: currentUser.email,
      role: currentUser.role,
      status: currentUser.status,
      sessionId,
      iat: decoded.iat,
      exp: decoded.exp,
    }

    return next()
  } catch (error) {
    return next(error)
  }
}

export const authorize = (...allowedRoles) => {
  return (req, _res, next) => {
    if (!req.user) {
      return next(unauthorized('Authentication is required.'))
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError(
          'You do not have permission to perform this action.',
          HTTP_STATUS.FORBIDDEN,
        ),
      )
    }

    return next()
  }
}
