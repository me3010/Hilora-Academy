import express from 'express'
import {
  analyzeAi,
  bindAi,
  ingestLiveAiStream,
} from '../controllers/ai.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import { analyzeAiSchema, bindAiSchema } from '../validation/ai.schema.js'

const router = express.Router()

router.use(authenticate, requireActiveAccount, authorize('admin', 'supervisor'))

router.post(
  '/bind',
  validate(bindAiSchema),
  withLock((req) => `ai:bind:${req.body.classId}`),
  bindAi,
)

router.post(
  '/analyze',
  validate(analyzeAiSchema),
  withLock((req) => {
    const actorId =
      req.currentUser?._id || req.user?._id || req.user?.userId || 'anon'
    const targetUserId = req.body?.userId || actorId
    return `ai:analyze:${req.body?.classId || 'global'}:${targetUserId}`
  }),
  analyzeAi,
)

router.post(
  '/stream/ingest',
  validate(analyzeAiSchema),
  withLock((req) => {
    const actorId =
      req.currentUser?._id || req.user?._id || req.user?.userId || 'anon'
    const targetUserId = req.body?.userId || actorId
    return `ai:stream:${req.body?.classId || 'global'}:${targetUserId}`
  }),
  ingestLiveAiStream,
)

export default router
