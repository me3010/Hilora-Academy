import { v2 as cloudinary } from 'cloudinary'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { AppError } from './appError.js'
import logger from './logger.js'

cloudinary.config({
  cloud_name: environment.cloudinary.cloudinaryCloudName,
  api_key: environment.cloudinary.cloudinaryApiKey,
  api_secret: environment.cloudinary.cloudinaryApiSecret,
  secure: true,
})

const isImageMime = (mime = '') => mime.startsWith('image/')
const isVideoOrAudioMime = (mime = '') =>
  mime.startsWith('video/') || mime.startsWith('audio/')

const resolveCloudinaryResourceType = (mime = '') => {
  if (isImageMime(mime)) return 'image'
  if (isVideoOrAudioMime(mime)) return 'video'
  return 'raw'
}

const resolveFallbackMime = (file) => {
  if (Buffer.isBuffer(file)) return 'application/octet-stream'
  return file.detectedMime || file.mimetype || 'application/octet-stream'
}

export const uploadFiles = async (files, folderName = 'hm_academy_uploads') => {
  if (!files || !Array.isArray(files) || files.length === 0) return null

  const uploadPromises = files.map((file) => {
    const isBufferOnly = Buffer.isBuffer(file)
    const buffer = isBufferOnly ? file : file.buffer
    const mime = resolveFallbackMime(file)
    const resourceType = resolveCloudinaryResourceType(mime)
    const isImage = resourceType === 'image'

    const uploadOptions = {
      folder: folderName,
      resource_type: resourceType,
      ...(isImage
        ? {
            fetch_format: 'auto',
            quality: 'auto',
          }
        : {}),
    }

    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        uploadOptions,
        (error, result) => {
          if (error) return reject(error)
          resolve({
            url: result.secure_url,
            publicId: result.public_id,
            resourceType: result.resource_type,
            mimeType: mime,
            durationSec: result.duration || 0,
            sizeBytes: result.bytes || file.size || buffer.length || 0,
          })
        },
      )
      stream.end(buffer)
    })
  })

  const settled = await Promise.allSettled(uploadPromises)
  const successfulUploads = settled
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value)
  const failedUpload = settled.find((result) => result.status === 'rejected')

  if (failedUpload) {
    const groupedPublicIds = new Map()

    for (const item of successfulUploads) {
      const resourceType = item.resourceType || 'raw'
      const ids = groupedPublicIds.get(resourceType) || []
      ids.push(item.publicId)
      groupedPublicIds.set(resourceType, ids)
    }

    await Promise.allSettled(
      [...groupedPublicIds.entries()].map(([resourceType, publicIds]) =>
        cloudinary.api.delete_resources(publicIds, {
          resource_type: resourceType,
        }),
      ),
    )

    const error = failedUpload.reason
    logger.error({
      message:
        'Cloudinary batch upload failed; successful partial uploads were scheduled for cleanup.',
      error: error?.message || error,
      uploadedCount: successfulUploads.length,
    })

    throw new AppError(
      'Failed to upload all requested files to Cloudinary.',
      HTTP_STATUS.INTERNAL_ERROR,
      { cause: error },
    )
  }

  logger.info({
    message: 'Files uploaded successfully to Cloudinary',
    count: successfulUploads.length,
  })
  return successfulUploads
}

export const deleteFiles = async (publicIds, resourceType = 'image') => {
  if (!publicIds || !Array.isArray(publicIds) || publicIds.length === 0)
    return null

  try {
    const result = await cloudinary.api.delete_resources(publicIds, {
      resource_type: resourceType,
    })
    logger.info({ message: 'Files deleted from Cloudinary', publicIds })
    return result
  } catch (error) {
    logger.error({
      message: 'Cloudinary Deletion Error',
      error: error.message,
    })
    throw new AppError(
      'Failed to delete files from Cloudinary',
      HTTP_STATUS.INTERNAL_ERROR,
      {
        cause: error,
      },
    )
  }
}

export const getPublicId = (url) => {
  if (!url || typeof url !== 'string' || !url.includes('cloudinary.com'))
    return null
  try {
    const parts = url.split('/upload/')
    if (parts.length < 2) return null

    const pathSegments = parts[1].split('/')
    const cleanSegments = pathSegments[0].startsWith('v')
      ? pathSegments.slice(1)
      : pathSegments

    const file = cleanSegments.join('/')
    const dotIndex = file.lastIndexOf('.')
    return dotIndex === -1 ? file : file.substring(0, dotIndex)
  } catch {
    return null
  }
}
