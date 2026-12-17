import AsyncHandler from 'express-async-handler'
import { HTTP_STATUS } from '../config/constants.js'
import { getCursorPagination } from '../middlewares/pagination.middleware.js'
import { normalizeStringArray } from '../models/course.model.js'
import {
  ClassSession,
  Course,
  Evaluation,
  Favorite,
  Material,
  User,
} from '../models/index.js'
import { emailQueue } from '../queues/files.queue.js'
import { ApiResponse } from '../services/apiResponse.service.js'
import { AppError } from '../services/appError.js'
import { uploadFiles } from '../services/cloudinary.service.js'

const resolveUserId = (req) =>
  req.currentUser?._id || req.user?._id || req.user?.userId

const collectMaterialUrls = async ({ req, bodyUrl, bodyUrls }) => {
  const uploadedFiles = Array.isArray(req.files)
    ? req.files
    : req.file
      ? [req.file]
      : []

  const urls = []

  if (uploadedFiles.length > 0) {
    const uploaded = await uploadFiles(uploadedFiles, 'hm_academy/materials')
    for (const item of uploaded || []) {
      if (item?.url) {
        urls.push(String(item.url).trim())
      }
    }
  }

  if (Array.isArray(bodyUrls)) {
    for (const item of bodyUrls) {
      if (typeof item === 'string' && item.trim()) {
        urls.push(item.trim())
      }
    }
  }

  if (typeof bodyUrl === 'string' && bodyUrl.trim()) {
    urls.push(bodyUrl.trim())
  }

  return [...new Set(urls)]
}

const enqueueEvaluationEmail = async ({
  to,
  fullName,
  evaluationType,
  isUpdate,
  classSessionId,
}) => {
  if (!to) return

  const title = isUpdate
    ? evaluationType === 'teacher_rating'
      ? 'Teacher Rating Updated'
      : 'Student Evaluation Updated'
    : evaluationType === 'teacher_rating'
      ? 'New Teacher Rating Received'
      : 'New Student Evaluation Added'

  const greetingName = fullName || 'there'
  const bodyText = isUpdate
    ? 'An existing evaluation on your profile was updated.'
    : evaluationType === 'teacher_rating'
      ? 'You have received a new rating on your profile.'
      : 'A new evaluation has been recorded on your profile.'

  const sessionLine = classSessionId
    ? `<p>Session ID: <strong>${classSessionId}</strong></p>`
    : ''

  const html = `
		<div style="font-family: Arial, sans-serif; line-height: 1.6;">
			<p>Hello ${greetingName},</p>
			<p>${bodyText}</p>
			${sessionLine}
			<p>HM Academy</p>
		</div>
	`

  await emailQueue.add(
    'evaluation-notification',
    {
      to,
      subject: `HM Academy - ${title}`,
      title,
      body: bodyText,
      html,
    },
    {
      removeOnComplete: true,
      removeOnFail: 100,
    },
  )
}

// ==================== COURSES ====================

export const listCourses = AsyncHandler(async (req, res) => {
  const { type, isActive, ...paginationQuery } = req.query
  const role = req.user?.role

  const baseQuery = {
    ...(role === 'admin' || role === 'supervisor'
      ? typeof isActive === 'boolean'
        ? { isActive }
        : {}
      : { isActive: true }),
    ...(type ? { type } : {}),
  }

  const result = await getCursorPagination(Course, paginationQuery, {
    baseQuery,
    searchFields: ['title', 'type', 'description'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
  })

  const hasSearch = Boolean(String(paginationQuery.search || '').trim())
  const message =
    hasSearch && result.data.length === 0
      ? 'No matching courses found.'
      : 'Courses retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const createCourse = AsyncHandler(async (req, res) => {
  const {
    title,
    type,
    categories = [],
    description = '',
    isActive = true,
  } = req.body

  const normalizedTitle = String(title || '').trim()
  const escapedTitle = normalizedTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  const existingCourse = await Course.findOne({
    title: new RegExp(`^${escapedTitle}$`, 'i'),
  })
    .select('_id')
    .lean()
    .exec()

  if (existingCourse) {
    throw new AppError(
      'A course with this title already exists.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const course = await Course.create({
    title: normalizedTitle,
    type,
    categories: normalizeStringArray(categories),
    description,
    isActive: isActive !== false,
  })

  return res
    .status(HTTP_STATUS.CREATED)
    .send(ApiResponse('Course created successfully.', course))
})

export const updateCourse = AsyncHandler(async (req, res) => {
  const course = await Course.findById(req.params.id).exec()
  if (!course) {
    throw new AppError('Course not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (req.body.categories !== undefined) {
    req.body.categories = normalizeStringArray(req.body.categories)
  }

  Object.assign(course, req.body)
  await course.save()

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Course updated successfully.', course))
})

// ==================== MATERIALS ====================

export const listMaterials = AsyncHandler(async (req, res) => {
  const { courseId, category, gradeLevel, kind, isActive, ...paginationQuery } =
    req.query
  const role = req.user?.role

  const baseQuery = {
    ...(role === 'admin' || role === 'supervisor' || role === 'teacher'
      ? typeof isActive === 'boolean'
        ? { isActive }
        : {}
      : { isActive: true }),
    ...(courseId ? { courseId } : {}),
    ...(category ? { category: String(category).trim().toLowerCase() } : {}),
    ...(gradeLevel
      ? { gradeLevel: String(gradeLevel).trim().toLowerCase() }
      : {}),
    ...(kind ? { kind: String(kind).trim().toLowerCase() } : {}),
  }

  const result = await getCursorPagination(Material, paginationQuery, {
    baseQuery,
    searchFields: ['title', 'category', 'gradeLevel', 'kind'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
    populate: [{ path: 'courseId', select: 'title type categories' }],
  })

  const hasSearchOrFilter = Boolean(
    String(paginationQuery.search || '').trim() ||
      courseId ||
      category ||
      gradeLevel ||
      kind,
  )

  const message =
    result.data.length === 0
      ? hasSearchOrFilter
        ? 'No matching materials found.'
        : 'No materials available yet.'
      : 'Materials retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const createMaterial = AsyncHandler(async (req, res) => {
  const {
    courseId,
    category,
    gradeLevel,
    title,
    kind,
    url,
    urls,
    isActive = true,
  } = req.body

  const normalizedTitle = String(title || '').trim()
  const escapedTitle = normalizedTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  const existingMaterial = await Material.findOne({
    courseId,
    title: new RegExp(`^${escapedTitle}$`, 'i'),
  })
    .select('_id')
    .lean()
    .exec()

  if (existingMaterial) {
    throw new AppError(
      'This material already exists for this course and cannot be added again.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const resolvedUrls = await collectMaterialUrls({
    req,
    bodyUrl: url,
    bodyUrls: urls,
  })

  if (resolvedUrls.length === 0) {
    throw new AppError(
      'Material file or URL is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const material = await Material.create({
    courseId,
    category,
    gradeLevel,
    title: normalizedTitle,
    kind,
    urls: resolvedUrls,
    isActive: isActive !== false,
  })

  return res
    .status(HTTP_STATUS.CREATED)
    .send(ApiResponse('Material created successfully.', material))
})

export const updateMaterial = AsyncHandler(async (req, res) => {
  const material = await Material.findById(req.params.id).exec()
  if (!material) {
    throw new AppError('Material not found.', HTTP_STATUS.NOT_FOUND)
  }

  const hasNewFiles =
    (Array.isArray(req.files) && req.files.length > 0) || Boolean(req.file)
  const hasBodyUrls =
    Array.isArray(req.body.urls) || typeof req.body.url === 'string'

  const updatePayload = { ...req.body }
  delete updatePayload.url

  if (hasNewFiles || hasBodyUrls) {
    const incomingUrls = await collectMaterialUrls({
      req,
      bodyUrl: req.body.url,
      bodyUrls: req.body.urls,
    })

    if (hasNewFiles) {
      const existingUrls = Array.isArray(material.urls) ? material.urls : []
      updatePayload.urls = [...new Set([...existingUrls, ...incomingUrls])]
    } else {
      updatePayload.urls = incomingUrls
    }
  }

  Object.assign(material, updatePayload)
  await material.save()

  return res
    .status(HTTP_STATUS.OK)
    .send(ApiResponse('Material updated successfully.', material))
})

// ==================== EVALUATIONS ====================

export const listEvaluations = AsyncHandler(async (req, res) => {
  const {
    evaluationType,
    targetUserId,
    reviewerId,
    classSessionId,
    isVisible,
    ...paginationQuery
  } = req.query
  const role = req.user?.role

  const baseQuery = {
    ...(role === 'admin' || role === 'supervisor'
      ? typeof isVisible === 'boolean'
        ? { isVisible }
        : {}
      : { isVisible: true }),
    ...(evaluationType ? { evaluationType } : {}),
    ...(targetUserId ? { targetUserId } : {}),
    ...(reviewerId ? { reviewerId } : {}),
    ...(classSessionId ? { classSessionId } : {}),
  }

  const result = await getCursorPagination(Evaluation, paginationQuery, {
    baseQuery,
    searchFields: ['comment'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
    populate: [
      { path: 'reviewerId', select: 'fullName role avatar' },
      { path: 'targetUserId', select: 'fullName role avatar' },
      { path: 'classSessionId', select: 'classCode lessonTopic startAt' },
    ],
  })

  const hasFilterOrSearch = Boolean(
    String(paginationQuery.search || '').trim() ||
      evaluationType ||
      targetUserId ||
      reviewerId ||
      classSessionId ||
      typeof isVisible === 'boolean',
  )

  const message =
    result.data.length === 0
      ? hasFilterOrSearch
        ? 'No matching evaluations found.'
        : 'No evaluations found yet.'
      : 'Evaluations retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const createEvaluation = AsyncHandler(async (req, res) => {
  const reviewerId = resolveUserId(req)
  const {
    evaluationType,
    targetUserId,
    classSessionId = null,
    rating = null,
    criteria = {},
    comment = '',
    isVisible = true,
  } = req.body

  if (String(reviewerId) === String(targetUserId)) {
    throw new AppError('You cannot evaluate yourself.', HTTP_STATUS.BAD_REQUEST)
  }

  const targetUser = await User.findById(targetUserId)
    .select('_id fullName email role')
    .lean()
    .exec()
  if (!targetUser) {
    throw new AppError('Target user not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (evaluationType === 'teacher_rating' && targetUser.role !== 'teacher') {
    throw new AppError(
      'Target user must be a teacher for teacher_rating.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  if (
    evaluationType === 'student_evaluation' &&
    targetUser.role !== 'student'
  ) {
    throw new AppError(
      'Target user must be a student for student_evaluation.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const normalizedSessionId = classSessionId || null
  if (normalizedSessionId) {
    const sessionExists = await ClassSession.exists({
      _id: normalizedSessionId,
    })
    if (!sessionExists) {
      throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
    }
  }

  const filter = {
    evaluationType,
    reviewerId,
    targetUserId,
    classSessionId: normalizedSessionId,
  }

  const existingEvaluation = await Evaluation.findOne(filter).lean().exec()

  const mergedCriteria = {
    ...(existingEvaluation?.criteria || {}),
    ...(criteria || {}),
  }

  const evaluation = await Evaluation.findOneAndUpdate(
    filter,
    {
      $setOnInsert: {
        evaluationType,
        reviewerId,
        targetUserId,
        classSessionId: normalizedSessionId,
      },
      $set: {
        rating,
        criteria: mergedCriteria,
        comment,
        isVisible,
      },
    },
    {
      upsert: true,
      returnDocument: 'after',
      setDefaultsOnInsert: true,
    },
  ).exec()

  const isUpdate = Boolean(existingEvaluation)

  await enqueueEvaluationEmail({
    to: targetUser.email,
    fullName: targetUser.fullName,
    evaluationType,
    isUpdate,
    classSessionId: normalizedSessionId ? String(normalizedSessionId) : null,
  }).catch(() => {})

  return res
    .status(isUpdate ? HTTP_STATUS.OK : HTTP_STATUS.CREATED)
    .send(
      ApiResponse(
        isUpdate
          ? 'Evaluation updated successfully.'
          : 'Evaluation submitted successfully.',
        evaluation,
      ),
    )
})

// ==================== FAVORITES ====================

export const listFavorites = AsyncHandler(async (req, res) => {
  const userId = resolveUserId(req)
  const { favoriteType, targetUserId, ...paginationQuery } = req.query

  const baseQuery = {
    userId,
    ...(favoriteType ? { favoriteType } : {}),
    ...(targetUserId ? { targetUserId } : {}),
  }

  const result = await getCursorPagination(Favorite, paginationQuery, {
    baseQuery,
    searchFields: ['notes'],
    allowedFilters: [],
    sortField: '_id',
    sortOrder: 'desc',
    populate: [
      { path: 'targetUserId', select: 'fullName role avatar teacherInfo.bio' },
    ],
  })

  const hasFilterOrSearch = Boolean(
    String(paginationQuery.search || '').trim() || favoriteType || targetUserId,
  )

  const message =
    result.data.length === 0
      ? hasFilterOrSearch
        ? 'No matching favorites found.'
        : 'No favorites found yet.'
      : 'Favorites retrieved successfully.'

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse(message, result.data, {
      pagination: result.pagination,
    }),
  )
})

export const toggleFavorite = AsyncHandler(async (req, res) => {
  const userId = resolveUserId(req)
  const { targetUserId, favoriteType, note = '' } = req.body

  if (String(userId) === String(targetUserId)) {
    throw new AppError(
      'You cannot add yourself to favorites.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const targetUser = await User.findById(targetUserId)
    .select('_id role')
    .lean()
    .exec()

  if (!targetUser) {
    throw new AppError('Target user not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (favoriteType === 'favorite_teacher' && targetUser.role !== 'teacher') {
    throw new AppError(
      'Target user must be a teacher for favorite_teacher.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const existingFavorite = await Favorite.findOne({
    userId,
    targetUserId,
    favoriteType,
  }).exec()

  if (existingFavorite) {
    const removedId = String(existingFavorite._id)
    await existingFavorite.deleteOne()

    return res.status(HTTP_STATUS.OK).send(
      ApiResponse('Removed from favorites.', {
        isFavorite: false,
        removedId,
        targetUserId,
        favoriteType,
      }),
    )
  }

  const normalizedNote = typeof note === 'string' ? note.trim() : ''
  const favorite = await Favorite.create({
    userId,
    targetUserId,
    favoriteType,
    note: normalizedNote || null,
    hasNote: Boolean(normalizedNote),
  })

  return res.status(HTTP_STATUS.OK).send(
    ApiResponse('Added to favorites.', {
      isFavorite: true,
      favorite,
    }),
  )
})
