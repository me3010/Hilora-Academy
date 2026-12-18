import dotenv from 'dotenv'

dotenv.config()

const parsePositiveNumber = (value, fallback, name) => {
  const parsed = Number(value ?? fallback)

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number.`)
  }

  return parsed
}

const parseOrigins = (value, fallback = []) => {
  if (!value) return fallback

  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
}

const nodeEnv = process.env.NODE_ENV || 'development'

if (!['development', 'production', 'test'].includes(nodeEnv)) {
  throw new Error('NODE_ENV must be development, production, or test.')
}

const isProduction = nodeEnv === 'production'

const jwtAccessSecret = process.env.JWT_ACCESS_SECRET
const jwtRefreshSecret = process.env.JWT_SECRET_REFRESH

if (!jwtAccessSecret || !jwtRefreshSecret) {
  throw new Error('JWT_ACCESS_SECRET and JWT_SECRET_REFRESH are required.')
}

if (jwtAccessSecret === jwtRefreshSecret) {
  throw new Error('Access and refresh JWT secrets must be different.')
}

if (
  isProduction &&
  (jwtAccessSecret.length < 32 || jwtRefreshSecret.length < 32)
) {
  throw new Error(
    'Production JWT secrets must each contain at least 32 characters.',
  )
}

const refreshDays = parsePositiveNumber(
  process.env.JWT_REFRESH_EXP_DAYS,
  7,
  'JWT_REFRESH_EXP_DAYS',
)

const environment = {
  port: parsePositiveNumber(process.env.PORT, 5000, 'PORT'),

  devAllowedOrigins: parseOrigins(process.env.DEV_ALLOWED_ORIGINS, [
    'http://localhost:3000',
    'http://localhost:5173',
  ]),

  prodAllowedOrigins: parseOrigins(process.env.PROD_ALLOWED_ORIGINS, []),

  nodeEnv,
  isProduction,
  isDevelopment: nodeEnv === 'development',
  isTest: nodeEnv === 'test',

  host: process.env.HOST || '0.0.0.0',
  logLevel: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),

  mongodbUrl: process.env.MONGODB_URI,
  redisUrl: process.env.REDIS_URL,

  auth: {
    jwtAccessSecret,
    jwtAccessExp: process.env.JWT_ACCESS_EXP || '15m',
    jwtRefreshSecret,
    jwtRefreshExpDays: refreshDays,
  },

  corsMaxAge: parsePositiveNumber(
    process.env.CORS_MAX_AGE,
    86400,
    'CORS_MAX_AGE',
  ),

  OTP_TTL: parsePositiveNumber(process.env.OTP_TTL, 300, 'OTP_TTL'),

  brevo: {
    brevoApiKey: process.env.BREVO_API_KEY,
    senderName: process.env.BREVO_SENDER_NAME,
    senderEmail: process.env.BREVO_SENDER_EMAIL,
  },

  cloudinary: {
    cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME,
    cloudinaryApiKey: process.env.CLOUDINARY_API_KEY,
    cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET,
  },

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  },

  livekit: {
    url: process.env.LIVEKIT_URL || '',
    apiKey: process.env.LIVEKIT_API_KEY || '',
    apiSecret: process.env.LIVEKIT_API_SECRET || '',

    webhookSecret:
      process.env.LIVEKIT_WEBHOOK_SECRET ||
      process.env.LIVEKIT_API_SECRET ||
      '',
  },

  recordingStorage: {
    provider: process.env.RECORDING_STORAGE_PROVIDER || 's3',
    bucket: process.env.RECORDING_S3_BUCKET || '',
    region: process.env.RECORDING_S3_REGION || 'auto',
    endpoint: process.env.RECORDING_S3_ENDPOINT || '',
    accessKey: process.env.RECORDING_S3_ACCESS_KEY || '',
    secretKey: process.env.RECORDING_S3_SECRET_KEY || '',
    forcePathStyle: process.env.RECORDING_S3_FORCE_PATH_STYLE === 'true',
    publicBaseUrl: process.env.RECORDING_PUBLIC_BASE_URL || '',
  },

  ai: {
    serviceUrl:
      process.env.AI_SERVICE_URL ||
      (process.env.GROQ_API_KEY
        ? 'https://api.groq.com/openai/v1'
        : 'https://api.openai.com/v1'),

    apiKey: process.env.AI_SERVICE_API_KEY || process.env.GROQ_API_KEY || '',

    sttModel:
      process.env.AI_STT_MODEL ||
      (process.env.GROQ_API_KEY ? 'whisper-large-v3-turbo' : 'whisper-1'),
    visionModel: process.env.AI_VISION_MODEL || 'gpt-4o-mini',
  },

  subscription: {
    defaultDays: parsePositiveNumber(
      process.env.SUBSCRIPTION_DEFAULT_DAYS,
      30,
      'SUBSCRIPTION_DEFAULT_DAYS',
    ),

    creditsPerCycle: parsePositiveNumber(
      process.env.SUBSCRIPTION_SESSION_CREDITS_PER_CYCLE,
      8,
      'SUBSCRIPTION_SESSION_CREDITS_PER_CYCLE',
    ),

    monthlyAbsenceLimit: Number(process.env.MONTHLY_ABSENCE_LIMIT ?? 2),
  },
}

if (
  !Number.isInteger(environment.subscription.monthlyAbsenceLimit) ||
  environment.subscription.monthlyAbsenceLimit < 0
) {
  throw new Error('MONTHLY_ABSENCE_LIMIT must be a non-negative integer.')
}

if (isProduction) {
  if (!environment.mongodbUrl) {
    throw new Error('MONGODB_URI is required in production.')
  }

  if (!environment.redisUrl) {
    throw new Error('REDIS_URL is required in production.')
  }

  if (!environment.prodAllowedOrigins.length) {
    throw new Error(
      'PROD_ALLOWED_ORIGINS must contain trusted production origins.',
    )
  }
  if (
    !environment.brevo.brevoApiKey ||
    !environment.brevo.senderName ||
    !environment.brevo.senderEmail
  ) {
    throw new Error(
      'BREVO_API_KEY, BREVO_SENDER_NAME and BREVO_SENDER_EMAIL are required in production.',
    )
  }
}

Object.freeze(environment)

export default environment
