import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from '../services/appError.js'

export const getCursorPagination = async (
  model,
  reqQuery = {},
  options = {},
) => {
  const limit = Math.min(
    parseInt(options.limit || reqQuery.limit, 10) || 20,
    100,
  )
  const lastId = options.lastId || reqQuery.lastId

  const filter = { ...(options.baseQuery || {}) }

  const searchFields = options.searchFields || ['name']
  const allowedFilters = options.allowedFilters || []
  const rangeFilters = options.rangeFilters || []

  const standardAllowedKeys = ['search', 'limit', 'lastId']
  const dynamicRangeKeys = rangeFilters.flatMap((f) => {
    const cap = f.charAt(0).toUpperCase() + f.slice(1)
    return [`min${cap}`, `max${cap}`]
  })

  const allValidQueryKeys = [
    ...standardAllowedKeys,
    ...allowedFilters,
    ...dynamicRangeKeys,
  ]

  const sentKeys = Object.keys(reqQuery)
  const invalidKeys = sentKeys.filter((key) => !allValidQueryKeys.includes(key))

  if (invalidKeys.length > 0) {
    throw new AppError(
      `Invalid query parameters or filter fields: [${invalidKeys.join(', ')}]. You cannot search or filter by these fields.`,
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const search =
    typeof reqQuery.search === 'string'
      ? reqQuery.search.trim().slice(0, 50)
      : ''
  if (search && searchFields.length > 0) {
    const searchOr = searchFields.map((field) => ({
      [field]: { $regex: search, $options: 'i' },
    }))

    if (filter.$or) {
      filter.$and = [
        ...(filter.$and || []),
        { $or: filter.$or },
        { $or: searchOr },
      ]
      delete filter.$or
    } else {
      filter.$or = searchOr
    }
  }

  allowedFilters.forEach((field) => {
    if (reqQuery[field] !== undefined) {
      filter[field] = reqQuery[field]
    }
  })

  rangeFilters.forEach((field) => {
    const capitalizedField = field.charAt(0).toUpperCase() + field.slice(1)
    const minParamKey = `min${capitalizedField}`
    const maxParamKey = `max${capitalizedField}`

    const minVal = reqQuery[minParamKey]
    const maxVal = reqQuery[maxParamKey]

    const minNum = minVal !== undefined ? Number.parseInt(minVal, 10) : NaN
    const maxNum = maxVal !== undefined ? Number.parseInt(maxVal, 10) : NaN

    if (
      (Number.isInteger(minNum) && minNum >= 0) ||
      (Number.isInteger(maxNum) && maxNum >= 0)
    ) {
      filter[field] = {}
      if (Number.isInteger(minNum) && minNum >= 0) filter[field].$gte = minNum
      if (Number.isInteger(maxNum) && maxNum >= 0) filter[field].$lte = maxNum
    }
  })

  if (lastId) {
    if (!model.db.base.Types.ObjectId.isValid(lastId)) {
      throw new AppError(
        'Invalid pagination cursor ID provided.',
        HTTP_STATUS.BAD_REQUEST || 400,
      )
    }
    filter._id =
      filter._id && typeof filter._id === 'object'
        ? { ...filter._id, $lt: lastId }
        : { $lt: lastId }
  }

  const sortField = options.sortField || '_id'
  const sortOrder = options.sortOrder === 'asc' ? 1 : -1
  const sortQuery = { [sortField]: sortOrder }

  let query = model
    .find(filter)
    .sort(sortQuery)
    .limit(limit + 1)
    .collation({ locale: 'en', strength: 2 })

  if (options.populate) {
    query = query.populate(options.populate)
  }

  const documents = await query.lean()

  const hasNextPage = documents.length > limit
  if (hasNextPage) {
    documents.pop()
  }

  const nextCursor =
    documents.length > 0 ? documents[documents.length - 1]._id : null

  return {
    data: documents,
    pagination: {
      limit,
      hasNextPage,
      nextCursor,
    },
  }
}
