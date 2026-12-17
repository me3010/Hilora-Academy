import path from 'node:path'
import { fileTypeFromBuffer } from 'file-type'
import multer from 'multer'
import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from '../services/appError.js'

const MAX_FILE_SIZE = 10 * 1024 * 1024  
const MAX_FILES = 5

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',

  'video/mp4',
  'video/webm',
  'video/quicktime',

  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/mp4',
  'audio/aac',
  'audio/x-m4a',

  'application/pdf',
  'text/plain',
])

const MIME_ALIASES = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/m4a': 'audio/x-m4a',
}

const COMPATIBLE_MIMES = {
  'audio/x-m4a': new Set(['audio/x-m4a', 'audio/mp4', 'video/mp4']),
  'audio/mp4': new Set(['audio/mp4', 'audio/x-m4a', 'video/mp4']),
  'video/mp4': new Set(['video/mp4', 'audio/mp4']),
  'video/quicktime': new Set(['video/quicktime', 'video/mp4']),
  'audio/mpeg': new Set(['audio/mpeg', 'audio/mp3']),
}

const normalizeMime = (mime) => {
  if (!mime || typeof mime !== 'string') return ''
  const clean = mime.split(';')[0].trim().toLowerCase()
  return MIME_ALIASES[clean] || clean
}

const sanitizeFilename = (name) => {
  const base = path.basename(String(name || 'file'))
  return base.replace(/[^\w.\-() ]+/g, '_').slice(0, 120) || 'file'
}

const storage = multer.memoryStorage()

const fileFilter = (_req, file, callback) => {
  const requestedMime = normalizeMime(file.mimetype)

  if (!ALLOWED_MIMES.has(requestedMime)) {
    return callback(
      new AppError(
        'Unsupported file type. Allowed formats are images, MP4/WebM/MOV videos, supported audio formats, PDF, and plain text.',
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      ),
      false,
    )
  }

  file.sanitizedName = sanitizeFilename(file.originalname)
  return callback(null, true)
}

const rawUpload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: MAX_FILES,
    fields: 20,
    fieldSize: 100 * 1024,
    parts: 30,
  },
  fileFilter,
})

const handleMulterError = (err, next) => {
  if (!err) return next()
  if (err instanceof AppError) return next(err)

  if (err.code === 'LIMIT_FILE_SIZE') {
    return next(
      new AppError(
        `File size exceeds the maximum limit of ${MAX_FILE_SIZE / (1024 * 1024)}MB.`,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      ),
    )
  }

  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
    return next(
      new AppError(
        `Invalid file upload or exceeded maximum of ${MAX_FILES} files.`,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      ),
    )
  }

  return next(
    new AppError(
      err.message || 'Failed to process uploaded file.',
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    ),
  )
}

export const upload = {
  single: (fieldName) => (req, res, next) =>
    rawUpload.single(fieldName)(req, res, (err) =>
      handleMulterError(err, next),
    ),
  array:
    (fieldName, maxCount = MAX_FILES) =>
    (req, res, next) =>
      rawUpload.array(fieldName, maxCount)(req, res, (err) =>
        handleMulterError(err, next),
      ),
  fields: (fieldsConfig) => (req, res, next) =>
    rawUpload.fields(fieldsConfig)(req, res, (err) =>
      handleMulterError(err, next),
    ),
  any: () => (req, res, next) =>
    rawUpload.any()(req, res, (err) => handleMulterError(err, next)),
}

const hasDisallowedControlChar = (text) => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    const isAllowedWhitespace = code === 9 || code === 10 || code === 13
    if (code < 32 && !isAllowedWhitespace) {
      return true
    }
  }
  return false
}

const isValidUtf8Text = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.includes(0)) {
    return false
  }

  const decoded = buffer.toString('utf8')
  if (decoded.includes('\uFFFD')) {
    return false
  }

  return !hasDisallowedControlChar(decoded)
}

const getFiles = (req) => {
  const result = []

  if (req.file) {
    result.push(req.file)
  }

  if (Array.isArray(req.files)) {
    result.push(...req.files)
  } else if (req.files && typeof req.files === 'object') {
    for (const group of Object.values(req.files)) {
      if (Array.isArray(group)) {
        result.push(...group)
      }
    }
  }

  return result
}

const isMimeAllowedMatch = (requestedMime, detectedMime) => {
  if (detectedMime === requestedMime) return true
  const allowedSet = COMPATIBLE_MIMES[requestedMime]
  return Boolean(  allowedSet?.has(detectedMime))
}

const verifyFile = async (file) => {
  const safeName = file.sanitizedName || sanitizeFilename(file.originalname)

  if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new AppError(
      `Uploaded file "${safeName}" is empty or invalid.`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  const requestedMime = normalizeMime(file.mimetype)

  if (!ALLOWED_MIMES.has(requestedMime)) {
    throw new AppError(
      `File type is not allowed for "${safeName}".`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  if (requestedMime === 'text/plain') {
    if (!isValidUtf8Text(file.buffer)) {
      throw new AppError(
        `Invalid plain text content in "${safeName}".`,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      )
    }

    file.detectedMime = 'text/plain'
    file.sanitizedName = safeName
    return
  }

  const detected = await fileTypeFromBuffer(file.buffer)

  if (!detected) {
    throw new AppError(
      `Could not verify the actual file format of "${safeName}".`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  const detectedMime = normalizeMime(detected.mime)

  if (!isMimeAllowedMatch(requestedMime, detectedMime)) {
    throw new AppError(
      `File content (${detectedMime}) does not match declared type (${requestedMime}) for "${safeName}".`,
      HTTP_STATUS.UNPROCESSABLE_ENTITY,
    )
  }

  file.detectedMime = detectedMime
  file.sanitizedName = safeName
}

export const validateUploadedFiles = async (req, _res, next) => {
  try {
    const files = getFiles(req)

    if (files.length > MAX_FILES) {
      throw new AppError(
        `A maximum of ${MAX_FILES} files is allowed.`,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      )
    }

    for (const file of files) {
      await verifyFile(file)
    }

    return next()
  } catch (error) {
    return next(error)
  }
}

export default upload
