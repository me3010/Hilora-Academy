import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { ClassSession, SubscriptionLedger, User } from '../models/index.js'
import { AppError } from './appError.js'
import logger from './logger.js'

const scopeIdempotencyKey = (operation, resourceId, suppliedKey) =>
  crypto
    .createHash('sha256')
    .update(`${operation}:${String(resourceId)}:${String(suppliedKey)}`)
    .digest('hex')

const toPlainObject = (value) =>
  value?.toObject ? value.toObject() : { ...(value || {}) }

const validatePositiveInteger = (value, name, max) => {
  const number = Number(value)

  if (!Number.isSafeInteger(number) || number <= 0 || number > max) {
    throw new AppError(
      `${name} must be a positive integer not exceeding ${max}.`,
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  return number
}

const validateReason = (reason) => {
  if (typeof reason !== 'string' || reason.trim().length < 3) {
    throw new AppError(
      'A reason containing at least 3 characters is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (reason.length > 500) {
    throw new AppError(
      'Reason cannot exceed 500 characters.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  return reason.trim()
}

const runTransaction = async (work) => {
  const session = await mongoose.startSession()

  try {
    let result

    await session.withTransaction(
      async () => {
        result = await work(session)
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      },
    )

    return result
  } finally {
    await session.endSession()
  }
}

const getExistingOperation = async (key) => {
  return SubscriptionLedger.findOne({
    idempotencyKey: key,
  })
    .lean()
    .exec()
}

const isDuplicateKeyError = (error) => error?.code === 11000

const returnExistingRenewal = async (studentId, key) => {
  const ledger = await getExistingOperation(key)

  if (!ledger) return null

  const student = await User.findById(studentId)
    .select('studentInfo.subscription')
    .lean()
    .exec()

  return {
    idempotentReplay: true,
    ledger,
    subscription: student?.studentInfo?.subscription || null,
  }
}

const returnExistingAdjustment = async (key) => {
  const ledger = await getExistingOperation(key)

  if (!ledger) return null

  return {
    idempotentReplay: true,
    ledger,
    balanceAfter: ledger.balanceAfter,
  }
}

export const renewStudentSubscription = async ({
  studentId,
  actorId = null,
  daysToAdd = environment.subscription.defaultDays,
  creditsToAdd = environment.subscription.creditsPerCycle,
  planCode = 'standard_monthly',
  autoRenew = undefined,
  idempotencyKey = null,
  reason = 'Subscription renewal',
}) => {
  if (!mongoose.isValidObjectId(studentId)) {
    throw new AppError(
      'A valid student ID is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const days = validatePositiveInteger(daysToAdd, 'daysToAdd', 3650)

  const credits = validatePositiveInteger(creditsToAdd, 'creditsToAdd', 100000)

  const resolvedReason = validateReason(reason)

  if (
    typeof planCode !== 'string' ||
    !planCode.trim() ||
    planCode.length > 100
  ) {
    throw new AppError('A valid planCode is required.', HTTP_STATUS.BAD_REQUEST)
  }

  if (autoRenew !== undefined && typeof autoRenew !== 'boolean') {
    throw new AppError('autoRenew must be a boolean.', HTTP_STATUS.BAD_REQUEST)
  }

  const key = idempotencyKey
    ? scopeIdempotencyKey('sub_renew', studentId, idempotencyKey)
    : `sub_renew:${crypto.randomUUID()}`

  const existing = await returnExistingRenewal(studentId, key)

  if (existing) return existing

  try {
    return await runTransaction(async (dbSession) => {
      const student = await User.findById(studentId).session(dbSession).exec()

      if (student?.role !== 'student') {
        throw new AppError('Student not found.', HTTP_STATUS.NOT_FOUND)
      }

      if (student.status !== 'active') {
        throw new AppError(
          'Cannot renew an inactive student account.',
          HTTP_STATUS.FORBIDDEN,
        )
      }

      const studentInfo = toPlainObject(student.studentInfo)
      const currentSub = toPlainObject(studentInfo.subscription)

      const balanceBefore = Number(currentSub.creditsBalance || 0)
      const balanceAfter = balanceBefore + credits

      if (!Number.isSafeInteger(balanceAfter)) {
        throw new AppError(
          'Subscription balance exceeds the supported limit.',
          HTTP_STATUS.BAD_REQUEST,
        )
      }

      const previousExpiresAt = currentSub.expiresAt
        ? new Date(currentSub.expiresAt)
        : null

      const now = new Date()

      const baseDate =
        previousExpiresAt && previousExpiresAt.getTime() > now.getTime()
          ? previousExpiresAt
          : now

      const newExpiresAt = new Date(
        baseDate.getTime() + days * 24 * 60 * 60 * 1000,
      )

      student.studentInfo = {
        ...studentInfo,
        subscription: {
          ...currentSub,
          isSubscribed: true,
          planCode: planCode.trim(),
          creditsBalance: balanceAfter,
          totalCreditsGranted:
            Number(currentSub.totalCreditsGranted || 0) + credits,
          autoRenew:
            typeof autoRenew === 'boolean'
              ? autoRenew
              : Boolean(currentSub.autoRenew),
          expiresAt: newExpiresAt,
          renewedAt: now,
          activatedBy: actorId || currentSub.activatedBy || null,
        },
      }

      student.markModified('studentInfo')

      await student.save({ session: dbSession })

      const [ledger] = await SubscriptionLedger.create(
        [
          {
            studentId: student._id,
            idempotencyKey: key,
            entryType: 'renew',
            creditsDelta: credits,
            balanceBefore,
            balanceAfter,
            previousExpiresAt,
            newExpiresAt,
            actorId: actorId || null,
            reason: resolvedReason,
            metadata: {
              daysToAdd: days,
              planCode: planCode.trim(),
            },
          },
        ],
        { session: dbSession },
      )

      return {
        idempotentReplay: false,
        ledger,
        subscription: student.studentInfo.subscription,
      }
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const replay = await returnExistingRenewal(studentId, key)

      if (replay) return replay
    }

    throw error
  }
}

export const adjustStudentSessionCredits = async ({
  studentId,
  classSessionId = null,
  creditsDelta,
  actorId = null,
  idempotencyKey = null,
  reason = 'Session balance adjustment',
}) => {
  if (!mongoose.isValidObjectId(studentId)) {
    throw new AppError(
      'A valid student ID is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (
    !Number.isSafeInteger(creditsDelta) ||
    creditsDelta === 0 ||
    Math.abs(creditsDelta) > 100000
  ) {
    throw new AppError(
      'creditsDelta must be a non-zero integer between -100000 and 100000.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (classSessionId && !mongoose.isValidObjectId(classSessionId)) {
    throw new AppError('Invalid class session ID.', HTTP_STATUS.BAD_REQUEST)
  }

  const resolvedReason = validateReason(reason)

  const key = idempotencyKey
    ? scopeIdempotencyKey('credit_adj', studentId, idempotencyKey)
    : `credit_adj:${crypto.randomUUID()}`

  const existing = await returnExistingAdjustment(key)

  if (existing) return existing

  try {
    return await runTransaction(async (dbSession) => {
      if (classSessionId) {
        const classSession = await ClassSession.findById(classSessionId)
          .session(dbSession)
          .select('_id isMakeup studentIds')
          .lean()
          .exec()

        if (!classSession) {
          throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
        }

        const assigned = (classSession.studentIds || []).some(
          (id) => String(id) === String(studentId),
        )

        if (!assigned) {
          throw new AppError(
            'Student is not assigned to this class session.',
            HTTP_STATUS.FORBIDDEN,
          )
        }

        if (creditsDelta < 0 && classSession.isMakeup) {
          throw new AppError(
            'Makeup sessions cannot deduct subscription credits.',
            HTTP_STATUS.BAD_REQUEST,
          )
        }
      }

      const student = await User.findById(studentId).session(dbSession).exec()

      if (student?.role !== 'student') {
        throw new AppError('Student not found.', HTTP_STATUS.NOT_FOUND)
      }

      if (creditsDelta > 0 && student.status !== 'active') {
        throw new AppError(
          'Cannot grant credits to an inactive student.',
          HTTP_STATUS.FORBIDDEN,
        )
      }

      const studentInfo = toPlainObject(student.studentInfo)
      const currentSub = toPlainObject(studentInfo.subscription)

      const balanceBefore = Number(currentSub.creditsBalance || 0)

      if (!Number.isSafeInteger(balanceBefore) || balanceBefore < 0) {
        throw new AppError(
          'Student subscription balance is invalid.',
          HTTP_STATUS.INTERNAL_ERROR,
        )
      }

      const requestedBalance = balanceBefore + creditsDelta

      if (requestedBalance < 0) {
        throw new AppError(
          'Insufficient subscription credits.',
          HTTP_STATUS.CONFLICT,
        )
      }

      const balanceAfter = requestedBalance

      const expiresAt = currentSub.expiresAt
        ? new Date(currentSub.expiresAt)
        : null

      const isActiveSubscription =
        balanceAfter > 0 && (!expiresAt || expiresAt.getTime() > Date.now())

      student.studentInfo = {
        ...studentInfo,
        subscription: {
          ...currentSub,
          creditsBalance: balanceAfter,
          totalCreditsGranted:
            Number(currentSub.totalCreditsGranted || 0) +
            Math.max(creditsDelta, 0),
          isSubscribed: isActiveSubscription,
        },
      }

      student.markModified('studentInfo')

      await student.save({ session: dbSession })

      const [ledger] = await SubscriptionLedger.create(
        [
          {
            studentId: student._id,
            classSessionId: classSessionId || null,
            idempotencyKey: key,
            entryType: creditsDelta < 0 ? 'deduct' : 'grant',
            creditsDelta,
            balanceBefore,
            balanceAfter,
            actorId: actorId || null,
            reason: resolvedReason,
          },
        ],
        { session: dbSession },
      )

      return {
        idempotentReplay: false,
        ledger,
        balanceAfter,
      }
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const replay = await returnExistingAdjustment(key)

      if (replay) return replay
    }

    throw error
  }
}

export const renewClassSessionWindow = async ({
  classSessionId,
  extendMinutes = 30,
}) => {
  if (!mongoose.isValidObjectId(classSessionId)) {
    throw new AppError(
      'A valid class session ID is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (
    !Number.isInteger(extendMinutes) ||
    extendMinutes === 0 ||
    extendMinutes < -120 ||
    extendMinutes > 240
  ) {
    throw new AppError(
      'extendMinutes must be an integer between -120 and 240, excluding zero.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const session = await ClassSession.findById(classSessionId).exec()

  if (!session) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (['cancelled', 'no_show'].includes(session.status)) {
    throw new AppError(
      'Cannot extend a cancelled or missed class.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const currentDuration = Number(session.durationMinutes || 60)
  const newDuration = currentDuration + extendMinutes

  if (newDuration < 15 || newDuration > 480) {
    throw new AppError(
      'Session duration must remain between 15 and 480 minutes.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const previousEndAt = new Date(session.endAt)

  if (Number.isNaN(previousEndAt.getTime())) {
    throw new AppError(
      'Class session end time is invalid.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }

  const newEndAt = new Date(previousEndAt.getTime() + extendMinutes * 60 * 1000)

  session.endAt = newEndAt
  session.durationMinutes = newDuration

  if (extendMinutes > 0 && session.status === 'completed') {
    throw new AppError(
      'A completed class cannot be reopened by extending its duration.',
      HTTP_STATUS.CONFLICT,
    )
  }

  await session.save()

  logger.info({
    message: 'Class session duration adjusted.',
    classId: String(session._id),
    extendMinutes,
    newDuration,
  })

  return {
    adjustedMinutes: extendMinutes,
    previousEndAt,
    newEndAt,
    durationMinutes: newDuration,
    session,
  }
}
