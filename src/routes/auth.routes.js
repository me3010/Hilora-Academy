import express from 'express'

import {
  deleteSession,
  forgotPassword,
  getSessions,
  googleLogin,
  login,
  logout,
  logoutAll,
  refresh,
  register,
  verifyForgotPasswordOtp,
  verifyRegisterOtp,
} from '../controllers/auth.controller.js'
import { authenticate } from '../middlewares/authentication.middleware.js'
import { authLimiter } from '../middlewares/authLimiter.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'

import {
  deleteSessionParamsSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  verifyForgotPasswordOtpSchema,
  verifyOtpSchema,
} from '../validation/auth.schema.js'

const router = express.Router()

router.post(
  '/login',
  authLimiter,
  withLock((req) => req.body.email),
  validate(loginSchema),
  login,
)
// http://localhost:5000/api/v1/auth/login

router.post(
  '/googlelogin',
  authLimiter,
  withLock((req) => req.body.email),
  googleLogin,
)
// http://localhost:5000/api/v1/auth/googlelogin

router.post(
  '/register/send-otp',
  authLimiter,
  withLock((req) => req.body.email, 5000),
  validate(registerSchema),
  register,
)
// http://localhost:5000/api/v1/auth/register/send-otp

router.post(
  '/register/verify-otp',
  authLimiter,
  withLock((req) => req.body.email, 5000),
  validate(verifyOtpSchema),
  verifyRegisterOtp,
)
// http://localhost:5000/api/v1/auth/register/verify-otp

router.post(
  '/forgotpassword/send-otp',
  authLimiter,
  withLock((req) => req.body.email, 5000),
  validate(forgotPasswordSchema),
  forgotPassword,
)
// http://localhost:5000/api/v1/auth/forgotpassword/send-otp

router.post(
  '/forgotpassword/verify-otp',
  authLimiter,
  validate(verifyForgotPasswordOtpSchema),
  verifyForgotPasswordOtp,
)
// http://localhost:5000/api/v1/auth/forgotpassword/verify-otp

router.post('/logout', authenticate, logout)
// http://localhost:5000/api/v1/auth/logout

router.post('/logout-all', authenticate, logoutAll)
// http://localhost:5000/api/v1/auth/logout-all

router.post('/refresh', refresh)
// http://localhost:5000/api/v1/auth/refresh
router.get('/sessions', authenticate, getSessions)
// http://localhost:5000/api/v1/auth/sessions

router.delete(
  '/sessions/:sessionId',
  authenticate,
  validate(deleteSessionParamsSchema, 'params'),
  deleteSession,
)
// http://localhost:5000/api/v1/sessions/:sessionId

export default router
