import express from 'express'
import { HTTP_STATUS } from '../config/constants.js'

import academicEngagementRoutes from './academicEngagement.routes.js'
import aiRoutes from './ai.routes.js'
import authRoutes from './auth.routes.js'
import chatRoutes from './chat.routes.js'
import livekitRoutes from './livekit.routes.js'
import scheduleAttendanceRoutes from './scheduleAttendance.routes.js'
import subscriptionRoutes from './subscription.routes.js'
import userRoutes from './user.routes.js'

const router = express.Router()

router.get('/health', (_req, res) =>
  res.status(HTTP_STATUS.OK).send({
    status: 'OK',
    timestamp: new Date().toISOString(),
  }),
)

router.use('/auth', authRoutes)
router.use('/users', userRoutes)
router.use('/chats', chatRoutes)
router.use('/academicEngagement', academicEngagementRoutes)
router.use('/scheduleAttendance', scheduleAttendanceRoutes)
router.use('/livekit', livekitRoutes)
router.use('/ai', aiRoutes)
router.use('/subscriptions', subscriptionRoutes)

export default router
