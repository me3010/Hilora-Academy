import axios from 'axios'
import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { AppError } from './appError.js'

const MAX_MEDIA_BASE64_LENGTH = 12 * 1024 * 1024
const MIME_ALLOWLIST = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/x-wav',
  'audio/m4a',
  'image/jpeg',
  'image/png',
  'image/webp',
])

const validateBase64 = (value, name) => {
  if (value == null || value === '') return
  if (
    typeof value !== 'string' ||
    value.length > MAX_MEDIA_BASE64_LENGTH ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  ) {
    throw new AppError(
      `Invalid ${name} base64 payload.`,
      HTTP_STATUS.BAD_REQUEST,
    )
  }
}

const validateMime = (mime, name) => {
  if (!MIME_ALLOWLIST.has(mime)) {
    throw new AppError(
      `Unsupported ${name} MIME type.`,
      HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE,
    )
  }
}

const getBaseUrl = () => {
  try {
    const parsed = new URL(environment.ai.serviceUrl)
    if (
      !['https:', 'http:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error('Invalid provider URL.')
    }
    if (environment.isProduction && parsed.protocol !== 'https:') {
      throw new Error('Production AI provider must use HTTPS.')
    }
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    throw new AppError(
      'Invalid AI_SERVICE_URL configuration.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }
}

const getProviderError = (error) =>
  error.response?.data?.error?.message ||
  error.response?.data?.message ||
  error.message ||
  'Unknown provider error'

const transcribeAudio = async ({
  baseUrl,
  apiKey,
  audioBase64,
  audioMimeType,
}) => {
  validateMime(audioMimeType, 'audio')

  const extension = audioMimeType.includes('webm')
    ? 'webm'
    : audioMimeType.includes('ogg')
      ? 'ogg'
      : audioMimeType.includes('mpeg')
        ? 'mp3'
        : audioMimeType.includes('wav')
          ? 'wav'
          : 'm4a'

  const form = new FormData()
  form.append(
    'file',
    new Blob([Buffer.from(audioBase64, 'base64')], { type: audioMimeType }),
    `recording.${extension}`,
  )
  form.append('model', environment.ai.sttModel)
  form.append('response_format', 'json')

  const response = await axios.post(`${baseUrl}/audio/transcriptions`, form, {
    headers: { Authorization: `Bearer ${apiKey}`, ...form.getHeaders?.() },
    timeout: 60000,
    maxBodyLength: 15 * 1024 * 1024,
    maxContentLength: 2 * 1024 * 1024,
  })

  if (typeof response.data?.text !== 'string') {
    throw new Error('AI provider returned no audio transcript.')
  }
  return response.data.text
}

const extractImageText = async ({
  baseUrl,
  apiKey,
  imageBase64,
  imageMimeType,
}) => {
  validateMime(imageMimeType, 'image')

  const response = await axios.post(
    `${baseUrl}/chat/completions`,
    {
      model: environment.ai.visionModel,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Extract all visible text from this image exactly. Return only the extracted text. Do not infer or add missing text.',
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:${imageMimeType};base64,${imageBase64}`,
                detail: 'high',
              },
            },
          ],
        },
      ],
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 60000,
      maxBodyLength: 15 * 1024 * 1024,
      maxContentLength: 2 * 1024 * 1024,
    },
  )

  const text = response.data?.choices?.[0]?.message?.content
  if (typeof text !== 'string') {
    throw new Error('AI provider returned no extracted image text.')
  }
  return text
}

export const dispatchAiMediaHook = async ({
  classId,
  userId,
  audioBase64 = null,
  imageBase64 = null,
  audioMimeType = 'audio/webm',
  imageMimeType = 'image/jpeg',
  transcript = '',
  extractedText = '',
}) => {
  validateBase64(audioBase64, 'audio')
  validateBase64(imageBase64, 'image')

  const needsProvider = Boolean(audioBase64 || imageBase64)
  if (!needsProvider) {
    return {
      externalProviderCalled: false,
      transcript: String(transcript || ''),
      extractedText: String(extractedText || ''),
    }
  }

  const apiKey = environment.ai.apiKey
  if (!apiKey) {
    throw new AppError(
      'AI provider credentials are not configured. Configure AI_SERVICE_API_KEY.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  const baseUrl = getBaseUrl()
  try {
    const [resolvedTranscript, resolvedExtractedText] = await Promise.all([
      audioBase64
        ? transcribeAudio({ baseUrl, apiKey, audioBase64, audioMimeType })
        : Promise.resolve(String(transcript || '')),
      imageBase64
        ? extractImageText({ baseUrl, apiKey, imageBase64, imageMimeType })
        : Promise.resolve(String(extractedText || '')),
    ])

    return {
      externalProviderCalled: true,
      classId: String(classId || ''),
      userId: String(userId || ''),
      transcript: resolvedTranscript,
      extractedText: resolvedExtractedText,
    }
  } catch (error) {
    throw new AppError(
      `AI media processing failed: ${getProviderError(error)}`,
      HTTP_STATUS.BAD_GATEWAY,
      { cause: error },
    )
  }
}
