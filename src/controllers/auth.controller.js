import AsyncHandler from 'express-async-handler'
import { OAuth2Client } from 'google-auth-library'
import { COOKIE_OPTIONS, HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { User } from '../models/index.js'
import { emailQueue } from '../queues/files.queue.js'
import {
  generateTokens,
  getAllSessions,
  refreshTokens,
  revokeRefreshToken,
  revokeSpecificSession,
  revokeUserSessions,
} from '../redis/jwt.service.js'
import { generateSecureOtp, saveOtp, verifyOtp } from '../redis/otp.service.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import {
  adminRegistrationAlertHtml,
  passwordOtpHtml,
  registerOtpHtml,
  userPendingApprovalHtml,
} from '../services/emailTemplates.service.js'

const assertAccountCanLogin = (user) => {
  if (!user) return

  if (user.status === 'banned') {
    const reason = user.banReason ? ` Reason: ${user.banReason}` : ''
    throw new AppError(
      `Your account is banned.${reason}`,
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (user.status === 'suspended') {
    throw new AppError(
      'Your account is temporarily suspended. Please contact administration.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (user.status === 'pending_approval') {
    throw new AppError(
      'Your account is pending admin approval.',
      HTTP_STATUS.FORBIDDEN,
    )
  }
}

///////////////////////////////////////////////////
const notifyAdminsOfPendingUser = async ({ applicantName, applicantEmail }) => {
  const admins = await User.find({ role: 'admin' })
    .select('_id email fullName')
    .lean()
    .exec()

  if (admins.length > 0) {
    await Promise.allSettled(
      admins.map((admin) =>
        emailQueue.add('send-admin-notification-email', {
          to: admin.email,
          subject: 'New User Registration - Pending Approval',
          html: String(
            adminRegistrationAlertHtml({
              adminName: admin.fullName,
              applicantName,
              applicantEmail,
            }),
          ),
        }),
      ),
    )
  }
}
///////////////////////////////////////////////////
export const register = AsyncHandler(async (req, res) => {
  const { fullName, email, password } = req.body

  const normalizedEmail = email.trim().toLowerCase()
  const cleanFullName =
    fullName?.trim() || normalizedEmail.split('@')[0] || 'User'

  const exists = await User.findOne({ email: normalizedEmail }).lean().exec()
  if (exists) {
    throw new AppError('User already exists.', HTTP_STATUS.CONFLICT)
  }

  const otp = generateSecureOtp()

  await saveOtp({
    email: normalizedEmail,
    otp,
    userData: {
      fullName: cleanFullName,
      email: normalizedEmail,
      password,
    },
  })

  await emailQueue.add('send-otp-email', {
    to: normalizedEmail,
    subject: 'Verify Your Email - HM Academy',
    html: String(registerOtpHtml(otp)),
  })

  res.status(HTTP_STATUS.OK).send(
    ApiResponse(
      'Verification OTP sent to your email. Please verify your email first.',
      {
        email: normalizedEmail,
        fullName: cleanFullName,
        isVerified: false,
      },
    ),
  )
})

///////////////////////////////////////////////////////
export const verifyRegisterOtp = AsyncHandler(async (req, res) => {
  const { email, otp } = req.body
  const normalizedEmail = email.trim().toLowerCase()

  const existingUser = await User.findOne({ email: normalizedEmail })
    .lean()
    .exec()
  if (existingUser) {
    throw new AppError('User already exists.', HTTP_STATUS.CONFLICT)
  }

  const userData = await verifyOtp({ email: normalizedEmail, otp })
  if (!userData) {
    throw new AppError('Invalid or expired OTP.', HTTP_STATUS.BAD_REQUEST)
  }

  const user = new User({
    fullName: userData.fullName || normalizedEmail.split('@')[0] || 'User',
    email: normalizedEmail,
    password: userData.password,
    status: 'pending_approval',
    isVerified: true,
  })
  await user.save()

  await emailQueue.add('send-user-pending-email', {
    to: user.email,
    subject: 'Registration Verified - Pending Admin Approval',
    html: String(userPendingApprovalHtml(user.fullName)),
  })

  await notifyAdminsOfPendingUser({
    applicantName: user.fullName,
    applicantEmail: user.email,
  })

  res.status(HTTP_STATUS.CREATED).send(
    ApiResponse(
      'Email verified successfully. Your account is pending admin approval before you can access the platform.',
      {
        _id: user._id.toString(),
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        status: user.status,
        isVerified: user.isVerified,
      },
    ),
  )
})

///////////////////////////////////////////////////////
export const login = AsyncHandler(async (req, res) => {
  const { email, password } = req.body
  const ip = req.ip
  const userAgent = req.headers['user-agent']
  const normalizedEmail = email.trim().toLowerCase()

  const user = await User.findOne({ email: normalizedEmail })
    .select('+password')
    .exec()

  if (!user || !(await user.comparePassword(password))) {
    throw new AppError('Invalid email or password.', HTTP_STATUS.UNAUTHORIZED)
  }

  assertAccountCanLogin(user)

  if (user.status !== 'active') {
    throw new AppError(
      `Your account is ${user.status}. Please contact support.`,
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const { accessToken, refreshToken } = await generateTokens({
    userId: user._id.toString(),
    userRole: user.role,
    ip,
    userAgent,
  })

  res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS)

  res.status(HTTP_STATUS.OK).send(
    ApiResponse('Logged in successfully.', {
      accessToken,
      _id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      status: user.status,
      isVerified: user.isVerified,
    }),
  )
})
////////////////////////////////////////////////////////////////
const googleClient = new OAuth2Client(environment.google.clientId)

export const googleLogin = AsyncHandler(async (req, res) => {
  const ip = req.ip
  const userAgent = req.headers['user-agent']

  let email, fullName, googleId

  if (environment.isDevelopment && req.body.bypassGoogle) {
    if (!req.body.email) {
      throw new AppError(
        'Email is required for dev bypass.',
        HTTP_STATUS.BAD_REQUEST,
      )
    }
    email = req.body.email.trim().toLowerCase()
    fullName = req.body.fullName || req.body.name || 'Test User'
    googleId = req.body.googleId || `mock_google_${email}`
  } else {
    const { idToken } = req.body
    if (!idToken) {
      throw new AppError('Google ID token is required', HTTP_STATUS.BAD_REQUEST)
    }

    let payload
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken,
        audience: environment.google.clientId,
      })
      payload = ticket.getPayload()
    } catch {
      throw new AppError(
        'Invalid or expired Google token.',
        HTTP_STATUS.UNAUTHORIZED,
      )
    }

    if (!payload?.email || !payload.email_verified) {
      throw new AppError(
        'Google account email is not verified.',
        HTTP_STATUS.UNAUTHORIZED,
      )
    }

    email = payload.email.trim().toLowerCase()
    fullName = payload.name
    googleId = payload.sub
  }

  let user = await User.findOne({ email }).exec()

  if (!user) {
    user = new User({
      fullName: fullName || email.split('@')[0] || 'Google User',
      email,
      googleId,
      role: 'student',
      status: 'pending_approval',
      isVerified: true,
    })
    await user.save({ validateBeforeSave: false })

    await emailQueue.add('send-user-pending-email', {
      to: user.email,
      subject: 'Registration Received - Pending Admin Approval',
      html: String(userPendingApprovalHtml(user.fullName)),
    })

    await notifyAdminsOfPendingUser({
      applicantName: user.fullName,
      applicantEmail: user.email,
    })

    return res.status(HTTP_STATUS.OK).send(
      ApiResponse(
        'Account created via Google and is pending admin approval before you can access the platform.',
        {
          _id: user._id.toString(),
          fullName: user.fullName,
          email: user.email,
          role: user.role,
          status: user.status,
          isVerified: user.isVerified,
        },
      ),
    )
  }

  if (user.googleId && user.googleId !== googleId) {
    throw new AppError(
      'This email is already linked to another Google account.',
      HTTP_STATUS.CONFLICT,
    )
  }

  let profileUpdated = false
  if (!user.googleId) {
    user.googleId = googleId
    profileUpdated = true
  }
  if (!user.isVerified) {
    user.isVerified = true
    profileUpdated = true
  }
  if (!user.fullName && fullName) {
    user.fullName = fullName
    profileUpdated = true
  }
  if (profileUpdated) {
    await user.save({ validateBeforeSave: false })
  }

  assertAccountCanLogin(user)

  if (user.status !== 'active') {
    throw new AppError(
      `Your account is ${user.status}. Please contact support.`,
      HTTP_STATUS.FORBIDDEN,
    )
  }

  user.lastLoginAt = new Date()
  await user.save({ validateBeforeSave: false })

  const { accessToken, refreshToken } = await generateTokens({
    userId: user._id.toString(),
    userRole: user.role,
    ip,
    userAgent,
  })

  res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS)

  res.status(HTTP_STATUS.OK).send(
    ApiResponse('Google authentication successful.', {
      accessToken,
      _id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      status: user.status,
    }),
  )
})
///////////////////////////////////////////////////

export const forgotPassword = AsyncHandler(async (req, res) => {
  const { email } = req.body
  const normalizedEmail = email.trim().toLowerCase()

  const exists = await User.findOne({ email: normalizedEmail }).lean().exec()
  const otp = generateSecureOtp()

  const successResponse = ApiResponse(
    'If an account exists, a password reset code has been sent to the email address provided.',
  )

  if (exists) {
    await saveOtp({ email: normalizedEmail, otp })

    await emailQueue.add('send-password-reset-email', {
      to: normalizedEmail,
      subject: 'Reset Your Password - HM Academy',
      html: String(passwordOtpHtml(otp)),
    })
  }

  return res.status(HTTP_STATUS.OK).send(successResponse)
})
///////////////////////////////////////////////////
export const verifyForgotPasswordOtp = AsyncHandler(async (req, res) => {
  const { email, otp, newPassword } = req.body
  const ip = req.ip
  const userAgent = req.headers['user-agent']
  const normalizedEmail = email.trim().toLowerCase()

  await verifyOtp({ email: normalizedEmail, otp })

  const user = await User.findOne({ email: normalizedEmail })
    .select('+password')
    .exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  assertAccountCanLogin(user)

  user.password = newPassword
  await user.save()
  await revokeUserSessions(user._id)

  const { accessToken, refreshToken } = await generateTokens({
    userId: user._id.toString(),
    userRole: user.role,
    ip,
    userAgent,
  })

  res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS)

  res.status(HTTP_STATUS.OK).send(
    ApiResponse('Password reset successfully.', {
      _id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      accessToken,
    }),
  )
})
///////////////////////////////////////////////////
export const logout = AsyncHandler(async (req, res) => {
  const refreshToken = req.cookies?.refreshToken
  const userId = req.user?._id || req.user?.userId || req.user?.id
  if (!refreshToken) {
    throw new AppError(
      'Already logged out or session does not exist.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  await revokeRefreshToken(userId, refreshToken)
  res.clearCookie('refreshToken', COOKIE_OPTIONS)

  res.status(HTTP_STATUS.OK).send(ApiResponse('Logged out successfully.'))
})
///////////////////////////////////////////////////
export const logoutAll = AsyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.userId || req.user?.id
  await revokeUserSessions(userId)
  res.clearCookie('refreshToken', COOKIE_OPTIONS)

  res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Logged out from all devices successfully.'))
})
///////////////////////////////////////////////////
export const refresh = AsyncHandler(async (req, res) => {
  const { refreshToken } = req.cookies || {}

  if (!refreshToken) {
    throw new AppError(
      'Refresh token not found. Please log in again.',
      HTTP_STATUS.UNAUTHORIZED,
    )
  }

  const currentIp = req.ip
  const currentUserAgent = req.headers['user-agent']

  const { accessToken: newAccessToken, refreshToken: newRefreshToken } =
    await refreshTokens({
      incomingRefreshToken: refreshToken,
      currentIp,
      currentUserAgent,
    })

  res.cookie('refreshToken', newRefreshToken, COOKIE_OPTIONS)

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Token refreshed successfully.', {
      accessToken: newAccessToken,
    }),
  )
})
///////////////////////////////////////////////////
export const getSessions = AsyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.userId || req.user?.id
  const sessions = await getAllSessions(userId)

  if (!sessions || sessions.length === 0) {
    throw new AppError('No active sessions found.', HTTP_STATUS.NOT_FOUND)
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Active sessions retrieved successfully.', sessions))
})
///////////////////////////////////////////////////
export const deleteSession = AsyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.userId || req.user?.id
  const { sessionId } = req.params

  if (!userId || !sessionId) {
    throw new AppError(
      'User ID and Session ID are required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const isRevoked = await revokeSpecificSession(userId, sessionId)
  if (!isRevoked) {
    throw new AppError(
      'Session not found or already revoked.',
      HTTP_STATUS.NOT_FOUND,
    )
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Session revoked successfully.'))
})
