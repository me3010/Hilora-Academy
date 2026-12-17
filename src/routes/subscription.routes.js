import express from 'express'
import {
  adjustStudentCredits,
  getSubscriptionBalance,
  renewSession,
  renewSubscription,
} from '../controllers/subscription.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import {
  adjustStudentCreditsSchema,
  renewSessionSchema,
  renewSubscriptionSchema,
} from '../validation/subscription.schema.js'

const router = express.Router()

router.use(authenticate, requireActiveAccount)

router.get(
  '/balance',
  authorize('student', 'parent', 'admin'),
  getSubscriptionBalance,
)
router.post(
  '/renew',
  authorize('admin'),
  validate(renewSubscriptionSchema),
  withLock((req) => `subscription:student:${req.body.studentId}`, 5000),
  renewSubscription,
)

router.post(
  '/credits/adjust',
  authorize('admin'),
  validate(adjustStudentCreditsSchema),
  withLock((req) => `subscription:student:${req.body.studentId}`, 5000),
  adjustStudentCredits,
)

router.post(
  '/sessions/renew',
  authorize('admin'),
  validate(renewSessionSchema),
  withLock((req) => `session:renew:${req.body.classSessionId}`, 5000),
  renewSession,
)

export default router
