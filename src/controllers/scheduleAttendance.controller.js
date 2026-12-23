import crypto from 'node:crypto'
import AsyncHandler from 'express-async-handler'
import { HTTP_STATUS } from '../config/constants.js'
import { getCursorPagination } from '../middlewares/pagination.middleware.js'
import {
  Attendance,
  ClassSession,
  Conversation,
  Course,
  Group,
  User,
} from '../models/index.js'
import {
  classReminderQueue,
  sessionMonitorQueue,
} from '../queues/files.queue.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import {
  DEFAULT_SESSION_MINUTES,
  evaluateAttendanceState,
  LATE_THRESHOLD_MINUTES,
} from '../services/attendanceRules.js'
import { runAttendanceScheduleMonitor } from '../services/attendanceSchedule.service.js'
import {
  addParticipantToConversation,
  getPrimaryAdmin,
} from '../services/conversation.service.js'
import { isClassStartConflict } from '../services/dateTime.js'

import {
  createLiveKitParticipantToken,
  provisionLiveKitRoomForSession,
} from '../services/livekitRoom.service.js'
import logger from '../services/logger.js'
import { startSessionTimerAndMonitor } from '../services/session.service.js'

const resolveUserId = (req) =>
  req.currentUser?._id || req.user?._id || req.user?.userId

const BLOCKED_STATUSES = new Set([
  'banned',
  'suspended',
  'blocked',
  'inactive',
  'disabled',
])

const assertActiveActor = async (req) => {
  const userId = resolveUserId(req)
  if (!userId) {
    throw new AppError('Unauthorized access.', HTTP_STATUS.UNAUTHORIZED)
  }

  const currentStatus = req.currentUser?.status || req.user?.status
  if (currentStatus) {
    if (
      BLOCKED_STATUSES.has(String(currentStatus).toLowerCase()) ||
      String(currentStatus).toLowerCase() !== 'active'
    ) {
      throw new AppError(
        'Your account is restricted or inactive. Access and actions are not allowed.',
        HTTP_STATUS.FORBIDDEN,
      )
    }
    return
  }

  const dbUser = await User.findById(userId).select('status').lean().exec()
  if (!dbUser || String(dbUser.status).toLowerCase() !== 'active') {
    throw new AppError(
      'Your account is restricted or inactive. Access and actions are not allowed.',
      HTTP_STATUS.FORBIDDEN,
    )
  }
}

const assertUsersActive = async (userIds = [], label = 'user') => {
  if (!Array.isArray(userIds) || userIds.length === 0) return
  const users = await User.find({ _id: { $in: userIds } })
    .select('_id status fullName')
    .lean()
    .exec()

  const restricted = users.filter(
    (u) =>
      BLOCKED_STATUSES.has(String(u.status || '').toLowerCase()) ||
      (u.status && String(u.status).toLowerCase() !== 'active'),
  )

  if (restricted.length > 0) {
    throw new AppError(
      `One or more ${label} accounts are banned or inactive and cannot be assigned.`,
      HTTP_STATUS.BAD_REQUEST,
    )
  }
}

const buildClassCode = () =>
  `CLS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`

const addIdempotentJob = async (queue, jobName, data, opts = {}) => {
  const jobId = opts.jobId
  if (jobId) {
    const existing = await queue.getJob(jobId)
    if (existing) return existing
  }

  return queue.add(jobName, data, {
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
    ...opts,
  })
}

const scheduleSessionAutomations = async (session) => {
  if (!session?._id || !session?.startAt || session.status === 'cancelled') {
    return null
  }

  const sessionId = String(session._id)
  const startMs = new Date(session.startAt).getTime()
  const endMs = session.endAt ? new Date(session.endAt).getTime() : null
  const nowMs = Date.now()

  if (Number.isNaN(startMs)) return null

  const recipients = [
    ...(session.teacherId ? [String(session.teacherId)] : []),
    ...(session.studentIds || []).map((id) => String(id)),
  ]

  const reminderStages = [
    { stage: 'pre_class_30m', runAtMs: startMs - 30 * 60 * 1000 },
    { stage: 'pre_class_5m', runAtMs: startMs - 5 * 60 * 1000 },
    { stage: 'class_started', runAtMs: startMs },
  ]

  for (const item of reminderStages) {
    const delay = Math.max(0, item.runAtMs - nowMs)
    if (item.runAtMs >= nowMs - 60 * 1000) {
      await addIdempotentJob(
        classReminderQueue,
        item.stage,
        {
          classId: sessionId,
          reminderStage: item.stage,
          recipientIds: recipients,
        },
        {
          jobId: `reminder-${sessionId}-${item.stage}`,
          delay,
        },
      )
    }
  }

  const fifteenMinAfterStartMs = startMs + 15 * 60 * 1000
  if (fifteenMinAfterStartMs >= nowMs - 60 * 1000) {
    await addIdempotentJob(
      sessionMonitorQueue,
      'delay_15m_check',
      {
        classId: sessionId,
        scheduledStartAt: new Date(startMs).toISOString(),
        isMakeup: Boolean(session.isMakeup),
        checkType: 'delay_15m',
      },
      {
        jobId: `monitor-${sessionId}-delay-15m`,
        delay: Math.max(0, fifteenMinAfterStartMs - nowMs),
      },
    )
  }

  if (endMs && !Number.isNaN(endMs) && endMs >= nowMs - 60 * 1000) {
    await addIdempotentJob(
      sessionMonitorQueue,
      'session_finalize',
      {
        classId: sessionId,
        scheduledStartAt: new Date(startMs).toISOString(),
        isMakeup: Boolean(session.isMakeup),
        checkType: 'finalize',
      },
      {
        jobId: `monitor-${sessionId}-finalize`,
        delay: Math.max(0, endMs - nowMs),
      },
    )
  }

  logger.info({
    message: 'Scheduled session reminders and attendance monitor jobs',
    classId: sessionId,
  })

  return { classId: sessionId, scheduled: true }
}

const createLinkedGroupConversation = async ({
  group,
  course,
  teacherId,
  studentIds = [],
  parentIds = [],
  adminId = null,
}) => {
  const admin = await getPrimaryAdmin(adminId).catch(() => null)
  const teacher = await User.findById(teacherId)
    .select('_id fullName role')
    .lean()
    .exec()

  const students =
    studentIds.length > 0
      ? await User.find({ _id: { $in: studentIds } })
          .select('_id fullName role')
          .lean()
          .exec()
      : []

  const extraParticipants =
    parentIds.length > 0
      ? await User.find({ _id: { $in: parentIds } })
          .select('_id fullName role')
          .lean()
          .exec()
      : []

  const isPrivate = group.groupType === 'private'
  const conversationType = isPrivate ? 'private_session' : 'group_session'
  const title = isPrivate
    ? `${students[0]?.fullName || group.name} - ${course.title}`
    : group.name

  const participantsMap = new Map()

  if (admin?._id) {
    participantsMap.set(String(admin._id), {
      userId: admin._id,
      role: 'admin_owner',
      joinedAt: new Date(),
    })
  }

  if (teacher?._id) {
    participantsMap.set(String(teacher._id), {
      userId: teacher._id,
      role: 'teacher',
      joinedAt: new Date(),
    })
  }

  for (const st of students) {
    participantsMap.set(String(st._id), {
      userId: st._id,
      role: 'student',
      joinedAt: new Date(),
    })
  }

  for (const person of extraParticipants) {
    const allowedRole = [
      'admin_owner',
      'supervisor',
      'teacher',
      'student',
      'parent',
    ].includes(person.role)
      ? person.role
      : 'parent'

    participantsMap.set(String(person._id), {
      userId: person._id,
      role: allowedRole,
      joinedAt: new Date(),
    })
  }

  return Conversation.create({
    type: conversationType,
    title,
    courseId: course._id,
    groupId: group._id,
    isSystemManaged: false,
    createdBy: adminId || admin?._id || teacher?._id || null,
    participants: [...participantsMap.values()],
    isArchived: false,
  })
}

export const listGroups = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const { courseId, teacherId, groupType, status, ...paginationQuery } =
    req.query
  const userId = resolveUserId(req)
  const role = req.user?.role

  const roleScope =
    role === 'admin' || role === 'supervisor'
      ? {}
      : role === 'teacher'
        ? { teacherId: userId }
        : { studentIds: userId }

  const baseQuery = {
    ...roleScope,
    ...(courseId ? { courseId } : {}),
    ...(teacherId ? { teacherId } : {}),
    ...(groupType ? { groupType } : {}),
    ...(status ? { status } : {}),
  }

  const result = await getCursorPagination(Group, paginationQuery, {
    baseQuery,
    searchFields: ['name', 'code', 'gradeLevel'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
    populate: [
      { path: 'courseId', select: 'title type' },
      { path: 'teacherId', select: 'fullName email avatar' },
      { path: 'studentIds', select: 'fullName email avatar' },
    ],
  })

  const message =
    result.data.length === 0
      ? 'No groups found.'
      : 'Groups retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const createGroup = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const {
    name,
    groupType,
    courseId,
    gradeLevel,
    teacherId,
    studentIds = [],
    addStudentIds = [],
    removeStudentIds = [],
    parentIds = [],
    extraParticipantIds = [],
    removeParticipantIds = [],
    recurringSchedule = [],
    daysPerWeek,
    conversationId = null,
    status,
  } = req.body

  const [course, teacher] = await Promise.all([
    Course.findById(courseId).select('_id title isActive').lean().exec(),
    User.findById(teacherId).select('_id role status').lean().exec(),
  ])

  if (!course?.isActive) {
    throw new AppError(
      'Referenced course does not exist or is inactive.',
      HTTP_STATUS.NOT_FOUND,
    )
  }

  if (teacher?.role !== 'teacher') {
    throw new AppError(
      'Referenced teacher was not found or has invalid role.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  await assertUsersActive([teacherId], 'teacher')

  const removeStudentSet = new Set(
    (removeStudentIds || []).map((id) => String(id)),
  )
  const removeExtraSet = new Set(
    (removeParticipantIds || []).map((id) => String(id)),
  )

  const extraParticipants = [
    ...new Set(
      [...(parentIds || []), ...(extraParticipantIds || [])].map((id) =>
        String(id),
      ),
    ),
  ].filter((id) => !removeExtraSet.has(id))

  if (extraParticipants.length > 0) {
    await assertUsersActive(extraParticipants, 'extra participant')
  }

  const escapedName = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  const existingGroup = await Group.findOne({
    courseId: course._id,
    teacherId: teacher._id,
    name: { $regex: `^${escapedName}$`, $options: 'i' },
    status: { $ne: 'archived' },
  }).exec()

  if (existingGroup) {
    const nextType = groupType || existingGroup.groupType

    let mergedStudents =
      studentIds.length > 0
        ? [...new Set(studentIds.map((id) => String(id)))]
        : [...new Set((existingGroup.studentIds || []).map((id) => String(id)))]

    mergedStudents = mergedStudents.filter((id) => !removeStudentSet.has(id))

    const incomingStudents = [
      ...new Set((addStudentIds || []).map((id) => String(id))),
    ].filter((id) => !removeStudentSet.has(id))

    if (incomingStudents.length > 0) {
      await assertUsersActive(incomingStudents, 'student')
      for (const sid of incomingStudents) {
        if (!mergedStudents.includes(sid)) {
          mergedStudents.push(sid)
        }
      }
    }

    if (mergedStudents.length > 0) {
      await assertUsersActive(mergedStudents, 'student')
    }

    if (nextType === 'private') {
      mergedStudents = mergedStudents.slice(0, 1)
    }

    existingGroup.name = name
    existingGroup.groupType = nextType
    existingGroup.gradeLevel =
      gradeLevel !== undefined ? gradeLevel : existingGroup.gradeLevel
    existingGroup.teacherId = teacher._id
    existingGroup.studentIds = mergedStudents
    if (recurringSchedule.length > 0) {
      existingGroup.recurringSchedule = recurringSchedule
    }
    if (daysPerWeek !== undefined) {
      existingGroup.daysPerWeek = daysPerWeek
    }
    if (conversationId) {
      existingGroup.conversationId = conversationId
    }
    if (status !== undefined) {
      existingGroup.status = status
    }

    await existingGroup.save()

    let linkedConversationId = existingGroup.conversationId
    if (!linkedConversationId) {
      const conversation = await createLinkedGroupConversation({
        group: existingGroup,
        course,
        teacherId: teacher._id,
        studentIds: mergedStudents,
        parentIds: extraParticipants,
        adminId: resolveUserId(req),
      })
      linkedConversationId = conversation._id
      existingGroup.conversationId = linkedConversationId
      await existingGroup.save()
    } else {
      const conv = await Conversation.findById(linkedConversationId).exec()
      if (conv) {
        for (const sid of [...mergedStudents, ...incomingStudents]) {
          await addParticipantToConversation({
            conversationId: conv._id,
            userId: sid,
            role: 'student',
          }).catch(() => {})
        }

        if (extraParticipants.length > 0) {
          const extraUsers = await User.find({
            _id: { $in: extraParticipants },
          })
            .select('_id role')
            .lean()
            .exec()

          for (const u of extraUsers) {
            const mappedRole = [
              'admin_owner',
              'supervisor',
              'teacher',
              'student',
              'parent',
            ].includes(u.role)
              ? u.role
              : 'parent'

            await addParticipantToConversation({
              conversationId: conv._id,
              userId: u._id,
              role: mappedRole,
            }).catch(() => {})
          }
        }

        const idsToRemove = [...removeStudentSet, ...removeExtraSet]
        if (idsToRemove.length > 0) {
          conv.participants = (conv.participants || []).filter(
            (p) => !idsToRemove.includes(String(p.userId)),
          )
          await conv.save()
        }
      }
    }

    return res.status(HTTP_STATUS.OK).send(
      ApiResponse('Group already existed; updated and synced successfully.', {
        group: existingGroup,
        conversationId: linkedConversationId,
        addedParticipantIds: extraParticipants,
        removedParticipantIds: [...removeStudentSet, ...removeExtraSet],
      }),
    )
  }

  let initialStudents = [
    ...new Set(
      [
        ...(studentIds || []).map((id) => String(id)),
        ...(addStudentIds || []).map((id) => String(id)),
      ].filter((id) => !removeStudentSet.has(id)),
    ),
  ]

  if (groupType === 'private') {
    initialStudents = initialStudents.slice(0, 1)
  }

  await assertUsersActive(initialStudents, 'student')

  const group = await Group.create({
    name,
    groupType,
    courseId: course._id,
    gradeLevel: gradeLevel || '',
    teacherId: teacher._id,
    studentIds: initialStudents,
    recurringSchedule,
    ...(daysPerWeek !== undefined ? { daysPerWeek } : {}),
    conversationId: conversationId || null,
    status: status || 'active',
  })

  let linkedConversationId = group.conversationId
  if (!linkedConversationId) {
    const conversation = await createLinkedGroupConversation({
      group,
      course,
      teacherId: teacher._id,
      studentIds: initialStudents,
      parentIds: extraParticipants,
      adminId: resolveUserId(req),
    })
    linkedConversationId = conversation._id
    group.conversationId = linkedConversationId
    await group.save()
  }

  return res.status(HTTP_STATUS.CREATED).send(
    ApiResponse('Group created successfully.', {
      group,
      conversationId: linkedConversationId,
      addedParticipantIds: extraParticipants,
    }),
  )
})
export const addStudentsToGroup = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const { studentIds = [] } = req.body
  const group = await Group.findById(req.params.id).exec()

  if (!group) {
    throw new AppError('Group not found.', HTTP_STATUS.NOT_FOUND)
  }

  await assertUsersActive(studentIds, 'student')

  const existingSet = new Set(group.studentIds.map((id) => String(id)))
  const uniqueIncoming = studentIds.filter((id) => !existingSet.has(String(id)))

  if (
    group.groupType === 'private' &&
    group.studentIds.length + uniqueIncoming.length > 1
  ) {
    throw new AppError(
      'Private group can only contain one student.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (uniqueIncoming.length > 0) {
    const validStudents = await User.find({
      _id: { $in: uniqueIncoming },
      role: 'student',
    })
      .select('_id')
      .lean()
      .exec()

    const validStudentIds = validStudents.map((s) => s._id)
    group.studentIds.push(...validStudentIds)
    await group.save()

    if (group.conversationId) {
      for (const sid of validStudentIds) {
        await addParticipantToConversation({
          conversationId: group.conversationId,
          userId: sid,
          role: 'student',
        }).catch(() => {})
      }
    }
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Students added to group successfully.', group))
})

export const listSessions = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const {
    courseId,
    groupId,
    teacherId,
    classType,
    status,
    ...paginationQuery
  } = req.query
  const userId = resolveUserId(req)
  const role = req.user?.role

  const roleScope =
    role === 'admin' || role === 'supervisor'
      ? {}
      : role === 'teacher'
        ? { teacherId: userId }
        : { studentIds: userId }

  const baseQuery = {
    ...roleScope,
    ...(courseId ? { courseId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(teacherId ? { teacherId } : {}),
    ...(classType ? { classType } : {}),
    ...(status ? { status } : {}),
  }

  const result = await getCursorPagination(ClassSession, paginationQuery, {
    baseQuery,
    searchFields: ['classCode', 'lessonTopic'],
    allowedFilters: [],
    sortField: 'startAt',
    sortOrder: 'desc',
    populate: [
      { path: 'courseId', select: 'title type' },
      { path: 'groupId', select: 'name code groupType' },
      { path: 'teacherId', select: 'fullName avatar' },
      { path: 'studentIds', select: 'fullName avatar' },
    ],
  })

  const message =
    result.data.length === 0
      ? 'No class sessions found.'
      : 'Class sessions retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const createSession = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const {
    sessionId,
    id: bodyId,
    classCode,
    classType,
    courseId,
    groupId,
    conversationId,
    teacherId,
    studentIds,
    addStudentIds = [],
    removeStudentIds = [],
    extraParticipantIds = [],
    removeParticipantIds = [],
    startAt,
    endAt,
    durationMinutes,
    isMakeup,
    originalClassId,
    externalJoinUrl,
    embedEnabled,
    lessonTopic,
    notes,
    status,
  } = req.body

  const targetSessionId = req.params?.id || sessionId || bodyId || null

  const [course, teacher, groupDoc] = await Promise.all([
    Course.findById(courseId).select('_id isActive').lean().exec(),
    User.findById(teacherId).select('_id role status').lean().exec(),
    groupId
      ? Group.findById(groupId)
          .select('_id status conversationId')
          .lean()
          .exec()
      : Promise.resolve(null),
  ])

  if (!course?.isActive) {
    throw new AppError(
      'Referenced course does not exist or is inactive.',
      HTTP_STATUS.NOT_FOUND,
    )
  }

  if (teacher?.role !== 'teacher') {
    throw new AppError('Invalid teacher account.', HTTP_STATUS.BAD_REQUEST)
  }

  if (groupId && !groupDoc) {
    throw new AppError('Referenced group not found.', HTTP_STATUS.NOT_FOUND)
  }

  const removeStudentSet = new Set(
    (removeStudentIds || []).map((uid) => String(uid)),
  )
  const removeExtraSet = new Set(
    (removeParticipantIds || []).map((uid) => String(uid)),
  )

  const extraIds = [
    ...new Set((extraParticipantIds || []).map((uid) => String(uid))),
  ].filter((uid) => !removeExtraSet.has(uid))

  await assertUsersActive([teacherId], 'teacher')
  await assertUsersActive(
    [
      ...(Array.isArray(studentIds)
        ? studentIds.map((uid) => String(uid))
        : []),
      ...(addStudentIds || []).map((uid) => String(uid)),
    ],
    'student',
  )
  if (extraIds.length > 0) {
    await assertUsersActive(extraIds, 'participant')
  }

  const startDate = new Date(startAt)
  const effectiveDuration = durationMinutes || DEFAULT_SESSION_MINUTES
  const endDate = endAt
    ? new Date(endAt)
    : new Date(startDate.getTime() + effectiveDuration * 60 * 1000)

  if (
    Number.isNaN(startDate.getTime()) ||
    Number.isNaN(endDate.getTime()) ||
    endDate <= startDate
  ) {
    throw new AppError(
      'Session end time must be after start time.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const normalizedCode = classCode
    ? String(classCode).trim().toUpperCase()
    : null

  const lookupFilters = [
    ...(targetSessionId ? [{ _id: targetSessionId }] : []),
    ...(normalizedCode ? [{ classCode: normalizedCode }] : []),
    {
      teacherId,
      courseId,
      ...(groupId ? { groupId } : {}),
      startAt: startDate,
      status: { $ne: 'cancelled' },
    },
  ]

  const existingSession = await ClassSession.findOne({
    $or: lookupFilters,
  }).exec()

  if (existingSession) {
    const nextTeacherId = teacherId || existingSession.teacherId
    const nextClassType = classType || existingSession.classType

    const overlappingClasses = await ClassSession.find({
      _id: { $ne: existingSession._id },
      teacherId: nextTeacherId,
      status: { $ne: 'cancelled' },
      startAt: { $lt: endDate },
      endAt: { $gt: startDate },
    })
      .select('startAt endAt status')
      .lean()
      .exec()

    if (isClassStartConflict(overlappingClasses, startDate, endDate)) {
      throw new AppError(
        'Teacher already has another class session scheduled during this time slot.',
        HTTP_STATUS.CONFLICT,
      )
    }

    let mergedStudents = Array.isArray(studentIds)
      ? [...new Set(studentIds.map((uid) => String(uid)))]
      : [
          ...new Set(
            (existingSession.studentIds || []).map((uid) => String(uid)),
          ),
        ]

    mergedStudents = mergedStudents.filter((uid) => !removeStudentSet.has(uid))

    const incomingStudents = [
      ...new Set((addStudentIds || []).map((uid) => String(uid))),
    ].filter((uid) => !removeStudentSet.has(uid))

    for (const sid of incomingStudents) {
      if (!mergedStudents.includes(sid)) {
        mergedStudents.push(sid)
      }
    }

    if (nextClassType === 'private') {
      mergedStudents = mergedStudents.slice(0, 1)
    }

    const timeChanged =
      new Date(existingSession.startAt).getTime() !== startDate.getTime() ||
      new Date(existingSession.endAt).getTime() !== endDate.getTime()

    if (normalizedCode) existingSession.classCode = normalizedCode
    if (classType !== undefined) existingSession.classType = classType
    if (courseId !== undefined) existingSession.courseId = courseId
    if (groupId !== undefined) existingSession.groupId = groupId || null
    if (conversationId !== undefined) {
      existingSession.conversationId =
        conversationId || groupDoc?.conversationId || null
    }
    if (teacherId !== undefined) existingSession.teacherId = teacherId
    existingSession.studentIds = mergedStudents
    existingSession.startAt = startDate
    existingSession.endAt = endDate
    existingSession.durationMinutes = effectiveDuration
    if (isMakeup !== undefined) existingSession.isMakeup = Boolean(isMakeup)
    if (originalClassId !== undefined) {
      existingSession.originalClassId = originalClassId || null
    }
    if (externalJoinUrl !== undefined) {
      existingSession.externalJoinUrl = externalJoinUrl || null
    }
    if (embedEnabled !== undefined) {
      existingSession.embedEnabled = Boolean(embedEnabled)
    }
    if (lessonTopic !== undefined) existingSession.lessonTopic = lessonTopic
    if (notes !== undefined) existingSession.notes = notes
    if (status !== undefined) existingSession.status = status

    await existingSession.save()

    if (removeStudentSet.size > 0) {
      await Attendance.deleteMany({
        classId: existingSession._id,
        studentId: { $in: [...removeStudentSet] },
      }).exec()
    }

    const targetConvId =
      existingSession.conversationId || groupDoc?.conversationId
    if (targetConvId) {
      for (const sid of [...mergedStudents, ...extraIds]) {
        await addParticipantToConversation({
          conversationId: targetConvId,
          userId: sid,
          role: extraIds.includes(sid) ? 'parent' : 'student',
        }).catch(() => {})
      }

      const idsToRemoveFromConv = [...removeStudentSet, ...removeExtraSet]
      if (idsToRemoveFromConv.length > 0) {
        const conv = await Conversation.findById(targetConvId).exec()
        if (conv) {
          conv.participants = (conv.participants || []).filter(
            (p) => !idsToRemoveFromConv.includes(String(p.userId)),
          )
          await conv.save()
        }
      }
    }

    if (timeChanged) {
      await scheduleSessionAutomations(existingSession).catch(() => {})
    }

    return res.status(HTTP_STATUS.OK).send(
      ApiResponse('Class session updated successfully.', {
        session: existingSession,
        addedStudentIds: incomingStudents,
        removedStudentIds: [...removeStudentSet],
        extraParticipantIds: extraIds,
      }),
    )
  }

  const overlappingClasses = await ClassSession.find({
    teacherId,
    status: { $ne: 'cancelled' },
    startAt: { $lt: endDate },
    endAt: { $gt: startDate },
  })
    .select('startAt endAt status')
    .lean()
    .exec()

  if (isClassStartConflict(overlappingClasses, startDate, endDate)) {
    throw new AppError(
      'Teacher already has another class session scheduled during this time slot.',
      HTTP_STATUS.CONFLICT,
    )
  }

  let initialStudents = [
    ...new Set(
      [
        ...(Array.isArray(studentIds)
          ? studentIds.map((uid) => String(uid))
          : []),
        ...(addStudentIds || []).map((uid) => String(uid)),
      ].filter((uid) => !removeStudentSet.has(uid)),
    ),
  ]

  if (classType === 'private') {
    initialStudents = initialStudents.slice(0, 1)
  }

  const session = await ClassSession.create({
    classCode: normalizedCode || buildClassCode(),
    classType,
    courseId,
    groupId: groupId || null,
    conversationId: conversationId || groupDoc?.conversationId || null,
    teacherId,
    studentIds: initialStudents,
    startAt: startDate,
    endAt: endDate,
    durationMinutes: effectiveDuration,
    isMakeup: Boolean(isMakeup),
    originalClassId: originalClassId || null,
    externalJoinUrl: externalJoinUrl || null,
    embedEnabled: embedEnabled !== false,
    lessonTopic: lessonTopic || '',
    notes: notes || '',
    ...(status ? { status } : {}),
  })

  const targetConvId = session.conversationId || groupDoc?.conversationId
  if (targetConvId && extraIds.length > 0) {
    for (const eid of extraIds) {
      await addParticipantToConversation({
        conversationId: targetConvId,
        userId: eid,
        role: 'parent',
      }).catch(() => {})
    }
  }

  await scheduleSessionAutomations(session).catch(() => {})

  return res.status(HTTP_STATUS.CREATED).send(
    ApiResponse('Class session created successfully.', {
      session,
      extraParticipantIds: extraIds,
    }),
  )
})

export const deleteSession = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const role = String(req.user?.role || '').toLowerCase()
  if (!['admin', 'supervisor'].includes(role)) {
    throw new AppError(
      'Only admin or supervisor can permanently delete a class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const { id } = req.params
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid class session ID.', HTTP_STATUS.BAD_REQUEST)
  }

  const session = await ClassSession.findById(id).exec()
  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  const sessionId = String(session._id)

  const jobIdsToRemove = [
    `reminder-${sessionId}-pre_class_30m`,
    `reminder-${sessionId}-pre_class_5m`,
    `reminder-${sessionId}-class_started`,
    `monitor-${sessionId}-delay-15m`,
    `monitor-${sessionId}-finalize`,
  ]

  await Promise.all(
    jobIdsToRemove.map(async (jid) => {
      const [reminderJob, monitorJob] = await Promise.all([
        classReminderQueue.getJob(jid).catch(() => null),
        sessionMonitorQueue.getJob(jid).catch(() => null),
      ])

      await Promise.all([
        reminderJob ? reminderJob.remove().catch(() => {}) : Promise.resolve(),
        monitorJob ? monitorJob.remove().catch(() => {}) : Promise.resolve(),
      ])
    }),
  )

  const deductedRecords = await Attendance.find({
    classId: session._id,
    deductedFromBalance: true,
  })
    .select('studentId')
    .lean()
    .exec()

  const refundedStudentIds = [
    ...new Set(deductedRecords.map((r) => String(r.studentId))),
  ]

  if (refundedStudentIds.length > 0) {
    await refundSessionCredits({
      session,
      studentIds: refundedStudentIds,
    })
  }

  await Attendance.deleteMany({ classId: session._id }).exec()
  await session.deleteOne()

  logger.info({
    message: 'Class session deleted permanently',
    classId: sessionId,
    classCode: session.classCode,
    refundedStudentsCount: refundedStudentIds.length,
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Class session deleted successfully.', {
      deletedSessionId: sessionId,
      classCode: session.classCode,
      refundedStudentsCount: refundedStudentIds.length,
      refundedStudentIds,
    }),
  )
})
export const startSession = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const { id } = req.params
  const actorId = String(resolveUserId(req))
  const role = String(
    req.user?.role || req.currentUser?.role || '',
  ).toLowerCase()

  if (!['admin', 'teacher'].includes(role)) {
    throw new AppError(
      'Only an admin or assigned teacher can start a class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const session = await ClassSession.findById(id).exec()
  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (role === 'teacher' && String(session.teacherId) !== actorId) {
    throw new AppError(
      'You can only start your own assigned class sessions.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (['cancelled', 'completed', 'no_show'].includes(session.status)) {
    throw new AppError(
      'This class session cannot be started.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (session.status === 'live' && session.actualStartedAt) {
    return res.status(HTTP_STATUS.OK).send(
      ApiResponse('Class session has already started.', {
        alreadyStarted: true,
        session,
      }),
    )
  }

  await provisionLiveKitRoomForSession(session)
  await session.save()

  const started = await startSessionTimerAndMonitor(session)

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Class session started successfully.', {
      alreadyStarted: false,
      session: started.classSession,
      timer: started.timer,
    }),
  )
})

export const joinSession = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const userId = String(resolveUserId(req))
  const role = String(
    req.user?.role || req.currentUser?.role || '',
  ).toLowerCase()
  const session = await ClassSession.findById(req.params.id).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (!['scheduled', 'live'].includes(session.status)) {
    throw new AppError(
      'This class session is not available for joining.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const isTeacher = String(session.teacherId) === userId
  const isStudent = (session.studentIds || []).some(
    (studentId) => String(studentId) === userId,
  )
  const isStaff = ['admin', 'supervisor'].includes(role)

  if (!isTeacher && !isStudent && !isStaff) {
    throw new AppError(
      'You are not assigned to this class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if ((isTeacher && role !== 'teacher') || (isStudent && role !== 'student')) {
    throw new AppError(
      'Account role does not match class assignment.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const moderationBanned = (session.moderationBannedUserIds || []).some(
    (id) => String(id) === userId,
  )

  if (moderationBanned) {
    throw new AppError(
      'Your access to this class session has been revoked.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (session.meetingProvider !== 'livekit' || !session.livekitRoomName) {
    await provisionLiveKitRoomForSession(session)
    await session.save()
  }

  const tokenData = await createLiveKitParticipantToken({
    classSession: session,
    userId,
    userName: req.user?.fullName || req.currentUser?.fullName || userId,
    role,
    ttlSeconds: 3600,
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(
      'LiveKit join token generated. Attendance is recorded only after the provider confirms participant_joined.',
      {
        classId: String(session._id),
        ...tokenData,
        attendanceRecorded: false,
        attendanceSource: 'livekit_webhook',
      },
    ),
  )
})

export const leaveSession = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const userId = String(resolveUserId(req))
  const role = String(
    req.user?.role || req.currentUser?.role || '',
  ).toLowerCase()
  const session = await ClassSession.findById(req.params.id)
    .select('_id teacherId studentIds livekitRoomName')
    .lean()
    .exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  const isTeacher = String(session.teacherId) === userId
  const isStudent = (session.studentIds || []).some(
    (studentId) => String(studentId) === userId,
  )
  const isStaff = ['admin', 'supervisor'].includes(role)

  if (!isTeacher && !isStudent && !isStaff) {
    throw new AppError(
      'You are not assigned to this class session.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(
      'Disconnect from the LiveKit room in the client. The signed participant_left webhook records the actual leave time.',
      {
        classId: String(session._id),
        userId,
        attendanceUpdated: false,
        attendanceSource: 'livekit_webhook',
      },
    ),
  )
})

export const upsertAttendanceRecord = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const actorId = String(resolveUserId(req))
  const role = String(req.user?.role || '').toLowerCase()
  const {
    classId,
    studentId,
    attendanceSource,
    status: explicitStatus,
    studentConfirmed,
    teacherConfirmed,
    studentJoinedAt,
    teacherJoinedAt,
    studentLeftAt,
    teacherLeftAt,
    zoomDurationSec,
    isAbsent,
    monthlyAbsenceLimit,
    editReason,
  } = req.body

  if (!['admin', 'supervisor', 'teacher'].includes(role)) {
    throw new AppError(
      'You are not allowed to record or update attendance.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const [session, studentDoc] = await Promise.all([
    ClassSession.findById(classId).exec(),
    User.findById(studentId).select('_id role status').lean().exec(),
  ])

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (studentDoc?.role !== 'student') {
    throw new AppError(
      'Referenced student was not found or has invalid role.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  await assertUsersActive([studentId], 'student')

  if (role === 'teacher' && String(session.teacherId) !== actorId) {
    throw new AppError(
      'You can only record attendance for your own class sessions.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const existing = await Attendance.findOne({ classId, studentId }).exec()

  const now = new Date()
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1)

  const absencesUsedInCycle = await Attendance.countDocuments({
    studentId,
    status: 'absent',
    createdAt: { $gte: monthStart, $lt: nextMonthStart },
    classId: { $ne: classId },
  }).exec()

  const nextStudentJoinedAt =
    studentJoinedAt !== undefined
      ? studentJoinedAt
      : (existing?.studentJoinedAt ?? null)
  const nextTeacherJoinedAt =
    teacherJoinedAt !== undefined
      ? teacherJoinedAt
      : (existing?.teacherJoinedAt ?? null)

  const effectiveIsAbsent =
    isAbsent !== undefined
      ? Boolean(isAbsent)
      : explicitStatus === 'absent'
        ? true
        : explicitStatus
          ? false
          : Boolean(existing?.status === 'absent')

  const nextStudentConfirmed =
    studentConfirmed !== undefined
      ? Boolean(studentConfirmed)
      : Boolean(existing?.studentConfirmed || nextStudentJoinedAt)

  const nextTeacherConfirmed =
    teacherConfirmed !== undefined
      ? Boolean(teacherConfirmed)
      : Boolean(existing?.teacherConfirmed || nextTeacherJoinedAt)

  const evaluation = evaluateAttendanceState({
    scheduledStartAt: session.startAt,
    studentJoinedAt: nextStudentJoinedAt,
    teacherJoinedAt: nextTeacherJoinedAt,
    studentConfirmed: nextStudentConfirmed,
    teacherConfirmed: nextTeacherConfirmed,
    isMakeup: Boolean(session.isMakeup),
    isAbsent: effectiveIsAbsent,
    lateThresholdMinutes: LATE_THRESHOLD_MINUTES,
    absencesUsedInCycle,
    monthlyAbsenceLimit,
  })

  const resolvedStatus = explicitStatus || evaluation.status
  const resolvedSource =
    attendanceSource ||
    (role === 'admin' || role === 'supervisor'
      ? 'manual_admin'
      : 'manual_teacher')

  const record = await Attendance.findOneAndUpdate(
    { classId, studentId },
    {
      $setOnInsert: {
        classId,
        studentId,
        teacherId: session.teacherId,
        deductedFromBalance: false,
      },
      $set: {
        attendanceSource: resolvedSource,
        studentConfirmed: nextStudentConfirmed,
        teacherConfirmed: nextTeacherConfirmed,
        ...(studentJoinedAt !== undefined ? { studentJoinedAt } : {}),
        ...(teacherJoinedAt !== undefined ? { teacherJoinedAt } : {}),
        ...(studentLeftAt !== undefined ? { studentLeftAt } : {}),
        ...(teacherLeftAt !== undefined ? { teacherLeftAt } : {}),
        ...(zoomDurationSec !== undefined ? { zoomDurationSec } : {}),
        studentLateMinutes: evaluation.lateMinutes,
        lateParty: evaluation.lateParty,
        isLateOver15Min: evaluation.isLateOver15Min,
        status: resolvedStatus,
        uiColorCode: evaluation.uiColorCode,
        recordedBy: actorId,
        ...(editReason !== undefined ? { editReason } : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).exec()

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Attendance record saved successfully.', {
      record,
      previousStatus: existing?.status || null,
    }),
  )
})

export const triggerAttendanceMonitor = AsyncHandler(async (req, res) => {
  await assertActiveActor(req)

  const role = String(req.user?.role || '').toLowerCase()
  if (!['admin', 'supervisor'].includes(role)) {
    throw new AppError(
      'Only admin or supervisor can trigger the attendance monitor.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const { timezone, monthlyAbsenceLimit } = req.body || {}
  const resolvedTimezone =
    typeof timezone === 'string' && timezone.trim()
      ? timezone.trim()
      : 'Africa/Cairo'

  try {
    Intl.DateTimeFormat(undefined, { timeZone: resolvedTimezone })
  } catch {
    throw new AppError('Invalid timezone.', HTTP_STATUS.BAD_REQUEST)
  }

  const parsedLimit =
    monthlyAbsenceLimit !== undefined ? Number(monthlyAbsenceLimit) : 2
  if (!Number.isInteger(parsedLimit) || parsedLimit < 0 || parsedLimit > 31) {
    throw new AppError(
      'monthlyAbsenceLimit must be an integer between 0 and 31.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const summary = await runAttendanceScheduleMonitor({
    now: new Date(),
    timezone: resolvedTimezone,
    monthlyAbsenceLimit: parsedLimit,
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Attendance schedule monitor executed.', summary))
})
