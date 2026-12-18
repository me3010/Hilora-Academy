import express from 'express'
import Joi from 'joi'
import {
  issueSessionJoinToken,
  provisionSessionRoom,
  receiveLiveKitWebhook,
  startSessionRecording,
  stopSessionRecording,
} from '../controllers/livekit.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import objectIdSchema from '../validation/id.schema.js'

const router = express.Router()

const sessionParamSchema = Joi.object({
  sessionId: objectIdSchema.required(),
}).unknown(false)

const tokenBodySchema = Joi.object({
  ttlSeconds: Joi.number().integer().min(60).max(3600).optional(),
}).unknown(false)

// LiveKit validates its own signed webhook authorization.
// Do not add user JWT authentication to this endpoint.
router.post('/webhook', receiveLiveKitWebhook)

router.post(
  '/rooms/:sessionId/provision',
  authenticate,
  requireActiveAccount,
  authorize('admin', 'supervisor'),
  validate(sessionParamSchema, 'params'),
  withLock((req) => `livekit:provision:${req.params.sessionId}`),
  provisionSessionRoom,
)

router.post(
  '/sessions/:sessionId/token',
  authenticate,
  requireActiveAccount,
  validate(sessionParamSchema, 'params'),
  validate(tokenBodySchema, 'body'),
  withLock((req) => `livekit:token:${req.params.sessionId}:${req.user._id}`),
  issueSessionJoinToken,
)

router.post(
  '/sessions/:sessionId/recording/start',
  authenticate,
  requireActiveAccount,
  authorize('admin', 'supervisor', 'teacher'),
  validate(sessionParamSchema, 'params'),
  withLock((req) => `livekit:recording:${req.params.sessionId}`),
  startSessionRecording,
)

router.post(
  '/sessions/:sessionId/recording/stop',
  authenticate,
  requireActiveAccount,
  authorize('admin', 'supervisor', 'teacher'),
  validate(sessionParamSchema, 'params'),
  withLock((req) => `livekit:recording:${req.params.sessionId}`),
  stopSessionRecording,
)

export default router
