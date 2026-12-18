import AsyncHandler from 'express-async-handler'
import mongoose from 'mongoose'

import { HTTP_STATUS } from '../config/constants.js'
import { getCursorPagination } from '../middlewares/pagination.middleware.js'
import { SubscriptionLedger, User } from '../models/index.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import {
  adjustStudentSessionCredits,
  renewClassSessionWindow,
  renewStudentSubscription,
} from '../services/subscription.service.js'

const resolveActorId = (req) => String(req.user?._id || req.user?.userId || '')

const assertAdmin = (req) => {
  if (req.user?.role !== 'admin') {
    throw new AppError(
      'Only admins are allowed to perform this action.',
      HTTP_STATUS.FORBIDDEN,
    )
  }
}

const resolveIdempotencyKey = (req) => {
  const headerKey = req.headers['idempotency-key']
  const bodyKey = req.body?.idempotencyKey

  if (headerKey && bodyKey && headerKey !== bodyKey) {
    throw new AppError('Conflicting idempotency keys.', HTTP_STATUS.BAD_REQUEST)
  }

  const key = headerKey || bodyKey || null

  if (
    key !== null &&
    (typeof key !== 'string' ||
      key.trim().length < 8 ||
      key.trim().length > 128)
  ) {
    throw new AppError(
      'Idempotency key must contain between 8 and 128 characters.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  return key ? key.trim() : null
}

const assertStudent = async (studentId) => {
  if (!mongoose.isValidObjectId(studentId)) {
    throw new AppError('Invalid student ID.', HTTP_STATUS.BAD_REQUEST)
  }

  const student = await User.findById(studentId)
    .select('_id fullName role status studentInfo')
    .lean()
    .exec()

  if (student?.role !== 'student') {
    throw new AppError('Student not found.', HTTP_STATUS.NOT_FOUND)
  }

  return student
}

const assertParentOwnsStudent = async (parentId, student) => {
  const parent = await User.findById(parentId)
    .select('_id role guardianInfo.childrenIds')
    .lean()
    .exec()

  if (parent?.role !== 'parent') {
    throw new AppError('Parent account not found.', HTTP_STATUS.NOT_FOUND)
  }

  const childrenIds = (parent.guardianInfo?.childrenIds || []).map((id) =>
    String(id),
  )

  const linkedByParent = childrenIds.includes(String(student._id))

  const linkedByStudent =
    String(student.studentInfo?.guardianId || '') === String(parentId)

  if (!linkedByParent && !linkedByStudent) {
    throw new AppError(
      'You are not authorized to access this student.',
      HTTP_STATUS.FORBIDDEN,
    )
  }
}

export const getSubscriptionBalance = AsyncHandler(async (req, res) => {
  const actorId = resolveActorId(req)
  const role = req.user?.role
  const { studentId, ...paginationQuery } = req.query

  if (!['student', 'parent', 'admin'].includes(role)) {
    throw new AppError(
      'You do not have permission to view subscription balances.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (role === 'student' && studentId && String(studentId) !== actorId) {
    throw new AppError(
      'Students can only view their own subscription balance.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (role !== 'student' && !studentId) {
    throw new AppError('studentId is required.', HTTP_STATUS.BAD_REQUEST)
  }

  const targetId = role === 'student' ? actorId : String(studentId)

  const student = await assertStudent(targetId)

  if (role === 'parent') {
    await assertParentOwnsStudent(actorId, student)
  }

  const ledgerResult = await getCursorPagination(
    SubscriptionLedger,
    paginationQuery,
    {
      baseQuery: {
        studentId: student._id,
      },
      allowedFilters: ['entryType'],
      rangeFilters: ['creditsDelta'],
      searchFields: ['reason'],
      limit: paginationQuery.limit || 20,
      lastId: paginationQuery.lastId,
      populate: [
        {
          path: 'actorId',
          select: 'fullName role',
        },
        {
          path: 'classSessionId',
          select: 'classCode lessonTopic startAt isMakeup',
        },
      ],
    },
  )

  const subscription = student.studentInfo?.subscription || {
    isSubscribed: false,
    creditsBalance: 0,
    expiresAt: null,
  }

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Subscription balance retrieved.', {
      studentId: String(student._id),
      fullName: student.fullName,
      status: student.status,
      subscription,
      ledger: ledgerResult.data,
      pagination: ledgerResult.pagination,
    }),
  )
})

export const renewSubscription = AsyncHandler(async (req, res) => {
  assertAdmin(req)

  const actorId = resolveActorId(req)

  const { studentId, daysToAdd, creditsToAdd, planCode, autoRenew, reason } =
    req.body

  const student = await assertStudent(studentId)

  const result = await renewStudentSubscription({
    studentId: String(student._id),
    actorId,
    daysToAdd,
    creditsToAdd,
    planCode,
    autoRenew,
    idempotencyKey: resolveIdempotencyKey(req),
    reason,
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Subscription renewed successfully.', result))
})

export const adjustStudentCredits = AsyncHandler(async (req, res) => {
  assertAdmin(req)

  const actorId = resolveActorId(req)

  const { studentId, classSessionId = null, creditsDelta, reason } = req.body

  const student = await assertStudent(studentId)

  const result = await adjustStudentSessionCredits({
    studentId: String(student._id),
    classSessionId,
    creditsDelta: Number(creditsDelta),
    actorId,
    idempotencyKey: resolveIdempotencyKey(req),
    reason,
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Student session credits updated successfully.', result))
})

export const renewSession = AsyncHandler(async (req, res) => {
  assertAdmin(req)

  const { classSessionId, extendMinutes } = req.body

  const result = await renewClassSessionWindow({
    classSessionId,
    extendMinutes: Number(extendMinutes),
  })

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Class session window updated successfully.', result))
})
