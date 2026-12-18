import express from 'express'
import {
  createGroup,
  createSession,
  deleteSession,
  joinSession,
  leaveSession,
  listGroups,
  listSessions,
  startSession,
  triggerAttendanceMonitor,
  upsertAttendanceRecord,
} from '../controllers/scheduleAttendance.controller.js'
import { requireActiveAccount } from '../middlewares/approvalGuard.middleware.js'
import {
  authenticate,
  authorize,
} from '../middlewares/authentication.middleware.js'
import { cache } from '../middlewares/cache.middleware.js'
import { clearCache } from '../middlewares/clearCache.middleware.js'
import { withLock } from '../middlewares/lock.middleware.js'
import validate from '../middlewares/validation.middleware.js'
import objectIdSchema from '../validation/id.schema.js'
import {
  createGroupSchema,
  createSessionSchema,
  listGroupsQuerySchema,
  listSessionsQuerySchema,
  recordAttendanceSchema,
  runAttendanceMonitorSchema,
} from '../validation/scheduleAttendance.schema.js'

const router = express.Router()

router.use(authenticate, requireActiveAccount)

// Groups
router.get(
  '/groups',
  authorize('admin', 'supervisor', 'teacher', 'student'),
  validate(listGroupsQuerySchema, 'query'),
  cache(90),
  listGroups,
)

router.post(
  '/groups',
  authorize('admin'),
  validate(createGroupSchema),
  withLock((req) => `group:upsert:${req.body.teacherId}:${req.body.courseId}`),
  clearCache('/scheduleAttendance/groups'),
  createGroup,
)

// Class Sessions
router.get(
  '/sessions',
  authorize('admin', 'supervisor', 'teacher', 'student'),
  validate(listSessionsQuerySchema, 'query'),
  cache(60),
  listSessions,
)

router.post(
  '/sessions',
  authorize('admin'),
  validate(createSessionSchema),
  withLock((req) => `session:create:${req.body.teacherId}`),
  clearCache('/scheduleAttendance/sessions'),
  createSession,
)

router.delete(
  '/sessions/:id',
  authorize('admin'),
  clearCache('/scheduleAttendance/sessions'),
  deleteSession,
)

router.post(
  '/sessions/:id/start',
  authorize('admin', 'teacher'),
  validate(objectIdSchema, 'params'),
  withLock((req) => `session:start:${req.params.id}`),
  clearCache('/scheduleAttendance/sessions'),
  startSession,
)

router.post(
  '/sessions/:id/join',
  authorize('admin', 'supervisor', 'teacher', 'student'),
  validate(objectIdSchema, 'params'),
  withLock(
    (req) =>
      `session:join:${req.params.id}:${req.user?._id || req.user?.userId}`,
    2000,
  ),
  clearCache('/scheduleAttendance/sessions'),
  joinSession,
)
router.post(
  '/sessions/:id/leave',
  authorize('admin', 'supervisor', 'teacher', 'student'),
  validate(objectIdSchema, 'params'),
  withLock(
    (req) =>
      `session:leave:${req.params.id}:${req.user?.userId || req.user?._id || req.user?.id || 'actor'}`,
  ),
  clearCache('/scheduleAttendance/sessions'),
  leaveSession,
)
// Attendance & Monitor
router.post(
  '/attendance',
  authorize('admin', 'supervisor'),
  validate(recordAttendanceSchema),
  withLock(
    (req) => `attendance:record:${req.body.classId}:${req.body.studentId}`,
  ),
  clearCache('/scheduleAttendance/sessions'),
  upsertAttendanceRecord,
)

router.post(
  '/attendance/monitor/run',
  authorize('admin', 'supervisor'),
  validate(runAttendanceMonitorSchema),
  withLock(() => 'attendance:monitor:run', 5000),
  clearCache('/scheduleAttendance/sessions'),
  triggerAttendanceMonitor,
)

export default router
