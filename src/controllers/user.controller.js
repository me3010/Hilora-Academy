import AsyncHandler from 'express-async-handler'
import { environment, HTTP_STATUS } from '../config/index.js'
import { getCursorPagination } from '../middlewares/pagination.middleware.js'
import { User } from '../models/index.js'
import { emailQueue } from '../queues/files.queue.js'
import { revokeUserSessions } from '../redis/jwt.service.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import { uploadFiles } from '../services/cloudinary.service.js'
import {
  autoJoinStaffToAdminGroup,
  getOrCreateSupervisorsAdminGroup,
  getOrCreateTeachersAdminGroup,
} from '../services/conversation.service.js'
import {
  accountApprovedHtml,
  accountStatusUpdatedHtml,
  accountUnbannedHtml,
} from '../services/emailTemplates.service.js'

const resolveActorId = (req) =>
  req.currentUser?._id || req.user?._id || req.user?.userId || req.user?.id

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isValidHttpUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

const resolveAvatarFromRequest = async (req) => {
  if (req.file) {
    const effectiveMime = req.file.detectedMime || req.file.mimetype || ''
    if (!effectiveMime.startsWith('image/')) {
      throw new AppError(
        'Avatar must be a valid image file.',
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      )
    }

    const uploaded = await uploadFiles([req.file], 'hm_academy/avatars')
    const uploadedUrl = uploaded?.[0]?.url || uploaded?.[0]?.secure_url
    if (!uploadedUrl) {
      throw new AppError(
        'Failed to upload avatar image.',
        HTTP_STATUS.INTERNAL_ERROR,
      )
    }
    return uploadedUrl
  }

  if (Object.hasOwn(req.body || {}, 'avatar')) {
    const rawAvatar = req.body.avatar
    if (rawAvatar === null || rawAvatar === '') {
      return null
    }
    if (environment.isProduction && !isValidHttpUrl(rawAvatar)) {
      throw new AppError(
        "In production, upload avatar images via multipart/form-data field 'avatar'.",
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      )
    }
    return rawAvatar
  }

  return undefined
}

const syncStaffGroupIfEligible = async (
  userDoc,
  adminId = null,
  previousRole = null,
) => {
  if (!userDoc?._id) return null

  const rolesToSync = new Set([userDoc.role, previousRole].filter(Boolean))
  const tasks = []

  if (rolesToSync.has('supervisor')) {
    tasks.push(getOrCreateSupervisorsAdminGroup({ adminId }))
  }
  if (rolesToSync.has('teacher')) {
    tasks.push(getOrCreateTeachersAdminGroup({ adminId }))
  }
  if (rolesToSync.has('admin')) {
    tasks.push(
      getOrCreateSupervisorsAdminGroup({
        adminId: userDoc.role === 'admin' ? userDoc._id : adminId,
      }),
      getOrCreateTeachersAdminGroup({
        adminId: userDoc.role === 'admin' ? userDoc._id : adminId,
      }),
    )
  }

  if (!tasks.length) return null
  return Promise.allSettled(tasks).catch(() => null)
}

const enqueueEmail = (jobName, payload) =>
  emailQueue.add(jobName, payload, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: true,
  })

const SELF_UPDATABLE_TOP_FIELDS = ['fullName', 'phone', 'country', 'timezone']

const FORBIDDEN_SELF_FIELDS = [
  'role',
  'status',
  'isVerified',
  'password',
  'googleId',
  'banReason',
  'bannedAt',
  'bannedBy',
  'passwordChangedAt',
]

export const updateMe = AsyncHandler(async (req, res) => {
  const userId = resolveActorId(req)

  const user = await User.findById(userId).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  for (const field of FORBIDDEN_SELF_FIELDS) {
    if (Object.hasOwn(req.body || {}, field)) {
      delete req.body[field]
    }
  }

  for (const field of SELF_UPDATABLE_TOP_FIELDS) {
    if (req.body?.[field] !== undefined) {
      user[field] = req.body[field]
    }
  }

  const resolvedAvatar = await resolveAvatarFromRequest(req)
  if (resolvedAvatar !== undefined) {
    user.avatar = resolvedAvatar
  }

  if (user.role === 'student' && isPlainObject(req.body?.studentInfo)) {
    const { curriculum, gradeLevel } = req.body.studentInfo
    if (curriculum !== undefined) user.studentInfo.curriculum = curriculum
    if (gradeLevel !== undefined) user.studentInfo.gradeLevel = gradeLevel
  }

  if (user.role === 'teacher' && isPlainObject(req.body?.teacherInfo)) {
    const allowedTeacherKeys = [
      'bio',
      'hourlyRate',
      'cvUrl',
      'specialties',
      'supportedCurricula',
      'availabilitySlots',
    ]
    for (const key of allowedTeacherKeys) {
      if (req.body.teacherInfo[key] !== undefined) {
        user.teacherInfo[key] = req.body.teacherInfo[key]
      }
    }
  }

  if (
    user.role === 'parent' &&
    isPlainObject(req.body?.guardianInfo) &&
    isPlainObject(req.body.guardianInfo.contactPreferences)
  ) {
    const currentPrefs =
      user.guardianInfo.contactPreferences?.toObject?.() ||
      user.guardianInfo.contactPreferences ||
      {}
    user.guardianInfo.contactPreferences = {
      ...currentPrefs,
      ...req.body.guardianInfo.contactPreferences,
    }
  }

  await user.save()

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Profile updated successfully.', user))
})

export const getMyChildren = AsyncHandler(async (req, res) => {
  const parentId = resolveActorId(req)

  const parent = await User.findById(parentId)
    .select('role guardianInfo.childrenIds')
    .lean()
    .exec()

  if (!parent) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  const childrenIds = Array.isArray(parent.guardianInfo?.childrenIds)
    ? parent.guardianInfo.childrenIds
    : []

  const children = await User.find({
    role: 'student',
    $or: [
      { _id: { $in: childrenIds } },
      { 'studentInfo.guardianId': parentId },
    ],
  })
    .select(
      'fullName email phone avatar status country timezone studentInfo.curriculum studentInfo.gradeLevel studentInfo.subscription createdAt',
    )
    .lean()
    .exec()

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Children retrieved successfully.', children))
})

export const getMe = AsyncHandler(async (req, res) => {
  const userId = resolveActorId(req)

  const user = await User.findById(userId).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Profile retrieved successfully.', user))
})

export const listUsers = AsyncHandler(async (req, res) => {
  const { role, status, country, ...paginationQuery } = req.query

  const isSupervisor = req.user?.role === 'supervisor'
  if (isSupervisor && role === 'parent') {
    throw new AppError(
      'Supervisors cannot view parent accounts.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const baseQuery = {
    ...(isSupervisor
      ? { role: { $in: ['student', 'teacher'] } }
      : role
        ? { role }
        : {}),
    ...(status ? { status } : {}),
    ...(country ? { country: country.toUpperCase() } : {}),
  }

  const result = await getCursorPagination(User, paginationQuery, {
    baseQuery,
    searchFields: ['fullName', 'email', 'phone'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Users retrieved successfully.', result.data, {
      pagination: result.pagination,
    }),
  )
})

export const getUserById = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const requesterId = String(resolveActorId(req))
  const requesterRole = req.user?.role

  const isAdmin = requesterRole === 'admin'
  const isSupervisor = requesterRole === 'supervisor'
  if (!isAdmin && requesterId !== String(id) && !isSupervisor) {
    throw new AppError(
      'You do not have permission to view this user profile.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  const user = await User.findById(id).select('-password -__v').lean().exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (isSupervisor && !['student', 'teacher'].includes(user.role)) {
    throw new AppError(
      'Supervisors can only view student and teacher accounts.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (isSupervisor) {
    delete user.guardianInfo
    if (user.studentInfo) {
      delete user.studentInfo.guardianId
    }
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('User retrieved successfully.', user))
})

export const createUserByAdmin = AsyncHandler(async (req, res) => {
  const adminId = resolveActorId(req)
  const normalizedEmail = req.body.email.trim().toLowerCase()

  const existing = await User.findOne({ email: normalizedEmail })
    .select('_id')
    .lean()
    .exec()
  if (existing) {
    throw new AppError(
      'A user with this email already exists.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const resolvedAvatar = await resolveAvatarFromRequest(req)

  const user = new User({
    ...req.body,
    ...(resolvedAvatar !== undefined ? { avatar: resolvedAvatar } : {}),
    email: normalizedEmail,
  })
  await user.save()

  if (user.status === 'active') {
    await autoJoinStaffToAdminGroup(user, adminId).catch(() => null)
  }

  return res
    .status(HTTP_STATUS.CREATED)
    .send(ApiResponse('User created successfully.', user))
})

export const updateUserByAdmin = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const adminId = resolveActorId(req)

  const user = await User.findById(id).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (
    String(user._id) === String(adminId) &&
    req.body?.status &&
    req.body.status !== 'active'
  ) {
    throw new AppError(
      'You cannot suspend or ban your own account.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const previousStatus = user.status
  const previousRole = user.role
  const resolvedAvatar = await resolveAvatarFromRequest(req)

  Object.assign(user, req.body)
  if (resolvedAvatar !== undefined) {
    user.avatar = resolvedAvatar
  }

  if (user.status === 'banned' && !user.bannedBy) {
    user.bannedBy = adminId
  }

  await user.save()

  const statusOrRoleChanged =
    previousStatus !== user.status || previousRole !== user.role

  if (statusOrRoleChanged) {
    const sideEffects = [syncStaffGroupIfEligible(user, adminId, previousRole)]

    if (user.status !== 'banned') {
      sideEffects.push(
        enqueueEmail('account-status-updated', {
          to: user.email,
          subject: 'Account Status Updated - HM Academy',
          html: accountStatusUpdatedHtml({
            fullName: user.fullName,
            status: user.status,
            role: user.role,
            reason: null,
          }),
        }),
      )
    }

    if (['banned', 'suspended'].includes(user.status)) {
      sideEffects.push(revokeUserSessions(user._id))
    }

    await Promise.allSettled(sideEffects)
  }

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('User updated successfully.', user))
})

export const approveUserAccount = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const adminId = resolveActorId(req)

  const user = await User.findById(id).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  user.status = 'active'
  user.isVerified = true
  user.banReason = null
  user.bannedAt = null
  user.bannedBy = null
  await user.save()

  await Promise.allSettled([
    syncStaffGroupIfEligible(user, adminId),
    enqueueEmail('account-approved', {
      to: user.email,
      subject: 'Your HM Academy Account is Approved!',
      html: accountApprovedHtml(user.fullName),
    }),
  ])

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('User account approved and activated.', user))
})

export const unbanUserAccount = AsyncHandler(async (req, res) => {
  const { id } = req.params
  const adminId = resolveActorId(req)

  const user = await User.findById(id).exec()
  if (!user) {
    throw new AppError('User not found.', HTTP_STATUS.NOT_FOUND)
  }

  user.status = 'active'
  user.banReason = null
  user.bannedAt = null
  user.bannedBy = null
  await user.save()

  await Promise.allSettled([
    syncStaffGroupIfEligible(user, adminId),
    enqueueEmail('account-unbanned', {
      to: user.email,
      subject: 'Account Ban Lifted - HM Academy',
      html: accountUnbannedHtml({
        fullName: user.fullName,
        reason: req.body?.reason || null,
      }),
    }),
  ])

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('User account unbanned successfully.', user))
})
