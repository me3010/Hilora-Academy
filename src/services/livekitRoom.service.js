import crypto from 'node:crypto'
import axios from 'axios'
import jwt from 'jsonwebtoken'

import { HTTP_STATUS } from '../config/constants.js'
import environment from '../config/environment.js'
import { AppError } from './appError.js'

const assertLiveKitConfigured = () => {
  const { url, apiKey, apiSecret } = environment.livekit

  if (!url || !apiKey || !apiSecret) {
    throw new AppError(
      'LiveKit is not configured. Configure LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  if (environment.isProduction && !url.startsWith('wss://')) {
    throw new AppError(
      'Production LiveKit URL must use secure WSS.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }
}

const assertRecordingStorageConfigured = () => {
  const s = environment.recordingStorage

  if (!s?.bucket || !s?.accessKey || !s?.secretKey) {
    throw new AppError(
      'Recording S3/R2 storage is not configured.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }
}

const getHttpUrl = () => {
  const configuredUrl = environment.livekit.url

  try {
    const parsed = new URL(configuredUrl)

    if (parsed.protocol === 'wss:') {
      parsed.protocol = 'https:'
    } else if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:'
    } else if (!['https:', 'http:'].includes(parsed.protocol)) {
      throw new Error('Unsupported protocol.')
    }

    parsed.pathname = ''
    parsed.search = ''
    parsed.hash = ''

    return parsed.origin
  } catch {
    throw new AppError(
      'Invalid LiveKit server URL.',
      HTTP_STATUS.INTERNAL_ERROR,
    )
  }
}

const createServiceToken = (grant) => {
  assertLiveKitConfigured()

  return jwt.sign(
    {
      video: grant,
    },
    environment.livekit.apiSecret,
    {
      algorithm: 'HS256',
      issuer: environment.livekit.apiKey,
      subject: 'hm-academy-server',
      expiresIn: 60,
    },
  )
}

const liveKitRequest = async (service, method, payload, grant) => {
  const token = createServiceToken(grant)

  try {
    const response = await axios.post(
      `${getHttpUrl()}/twirp/livekit.${service}/${method}`,
      payload,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
        maxContentLength: 1024 * 1024,
        maxBodyLength: 1024 * 1024,
      },
    )

    return response.data
  } catch (error) {
    const providerMessage =
      error.response?.data?.msg ||
      error.response?.data?.message ||
      error.message

    throw new AppError(
      `LiveKit ${method} failed: ${providerMessage}`,
      error.response?.status === 401 || error.response?.status === 403
        ? HTTP_STATUS.BAD_GATEWAY
        : HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }
}

export const buildLiveKitRoomName = (classSession) => {
  if (!classSession?._id) {
    throw new AppError(
      'A valid class session is required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const seed = crypto
    .createHash('sha256')
    .update(String(classSession._id))
    .digest('hex')
    .slice(0, 20)

  return `hm_academy_${seed}`
}

const listRoom = async (roomName) => {
  const result = await liveKitRequest(
    'RoomService',
    'ListRooms',
    {
      names: [roomName],
    },
    {
      roomList: true,
    },
  )

  return (result.rooms || []).find((room) => room.name === roomName) || null
}

export const provisionLiveKitRoomForSession = async (classSession) => {
  assertLiveKitConfigured()

  if (!classSession?._id) {
    throw new AppError('Class session not found.', HTTP_STATUS.NOT_FOUND)
  }

  if (['cancelled', 'completed', 'no_show'].includes(classSession.status)) {
    throw new AppError(
      'Cannot provision a room for an inactive class session.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const roomName = buildLiveKitRoomName(classSession)

  let room = await listRoom(roomName)

  if (!room) {
    const maxParticipants = Math.max(
      (classSession.studentIds?.length || 0) + 5,
      10,
    )

    try {
      room = await liveKitRequest(
        'RoomService',
        'CreateRoom',
        {
          name: roomName,
          emptyTimeout: 600,
          maxParticipants,
          metadata: JSON.stringify({
            classId: String(classSession._id),
            classCode: classSession.classCode,
            teacherId: String(classSession.teacherId),
          }),
        },
        {
          roomCreate: true,
          roomAdmin: true,
          room: roomName,
        },
      )
    } catch (createError) {
      room = await listRoom(roomName).catch(() => null)

      if (!room) {
        throw createError
      }
    }
  }

  if (!room?.name || room.name !== roomName) {
    throw new AppError(
      'LiveKit did not confirm the requested room.',
      HTTP_STATUS.BAD_GATEWAY,
    )
  }

  classSession.meetingProvider = 'livekit'
  classSession.meetingRoomId = roomName
  classSession.livekitRoomName = roomName

  classSession.meetingJoinUrl = null

  return classSession
}

export const createLiveKitParticipantToken = async ({
  classSession,
  userId,
  userName,
  role,
  ttlSeconds = 3600,
}) => {
  assertLiveKitConfigured()

  if (!classSession?._id || !classSession.livekitRoomName) {
    throw new AppError(
      'LiveKit room has not been provisioned.',
      HTTP_STATUS.CONFLICT,
    )
  }

  if (
    !userId ||
    !['admin', 'supervisor', 'teacher', 'student'].includes(role)
  ) {
    throw new AppError(
      'Invalid LiveKit participant identity or role.',
      HTTP_STATUS.FORBIDDEN,
    )
  }

  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
    throw new AppError(
      'Token lifetime must be between 60 and 3600 seconds.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  const room = await listRoom(classSession.livekitRoomName)

  if (!room) {
    throw new AppError(
      'LiveKit room no longer exists. Provision the room again.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    )
  }

  const privileged = ['admin', 'supervisor', 'teacher'].includes(role)

  const token = jwt.sign(
    {
      name: String(userName || 'Participant').slice(0, 100),
      metadata: JSON.stringify({
        userId: String(userId),
        role,
        classId: String(classSession._id),
      }),
      video: {
        roomJoin: true,
        room: classSession.livekitRoomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
        roomAdmin: privileged,
        roomRecord: false,
      },
    },
    environment.livekit.apiSecret,
    {
      algorithm: 'HS256',
      issuer: environment.livekit.apiKey,
      subject: String(userId),
      expiresIn: ttlSeconds,
    },
  )

  return {
    token,
    roomName: classSession.livekitRoomName,
    url: environment.livekit.url,
    expiresInSeconds: ttlSeconds,
    simulated: false,
  }
}

export const removeLiveKitParticipant = async ({ classSession, userId }) => {
  assertLiveKitConfigured()

  if (!classSession?.livekitRoomName || !userId) {
    throw new AppError(
      'LiveKit room and participant identity are required.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  return liveKitRequest(
    'RoomService',
    'RemoveParticipant',
    {
      room: classSession.livekitRoomName,
      identity: String(userId),
    },
    {
      roomAdmin: true,
      room: classSession.livekitRoomName,
    },
  )
}

export const startSessionRecordingEgress = async (classSession) => {
  assertLiveKitConfigured()
  assertRecordingStorageConfigured()

  if (!classSession?._id || !classSession.livekitRoomName) {
    throw new AppError(
      'LiveKit room has not been provisioned.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const s = environment.recordingStorage
  const objectKey = `recordings/sessions/${classSession._id}/${Date.now()}.mp4`

  const egressResponse = await liveKitRequest(
    'Egress',
    'StartRoomCompositeEgress',
    {
      room_name: classSession.livekitRoomName,
      layout: 'grid',
      file_outputs: [
        {
          file_type: 'MP4',
          filepath: objectKey,
          s3: {
            access_key: s.accessKey,
            secret: s.secretKey,
            region: s.region,
            endpoint: s.endpoint || undefined,
            bucket: s.bucket,
            force_path_style: s.forcePathStyle,
          },
        },
      ],
    },
    {
      roomRecord: true,
      roomAdmin: true,
      room: classSession.livekitRoomName,
    },
  )

  const egressId = egressResponse?.egress_id || egressResponse?.egressId
  if (!egressId) {
    throw new AppError(
      'LiveKit Egress did not return an egressId.',
      HTTP_STATUS.BAD_GATEWAY,
    )
  }

  classSession.recordingEgressId = egressId
  classSession.recordingStatus = 'recording'
  classSession.recordingStorage = {
    provider: s.provider,
    bucket: s.bucket,
    objectKey,
    playbackUrl: s.publicBaseUrl
      ? `${s.publicBaseUrl.replace(/\/+$/, '')}/${objectKey}`
      : null,
  }

  return classSession
}

export const stopSessionRecordingEgress = async (classSession) => {
  assertLiveKitConfigured()

  if (!classSession?.recordingEgressId) {
    throw new AppError(
      'No active recording egress found for this session.',
      HTTP_STATUS.CONFLICT,
    )
  }

  const result = await liveKitRequest(
    'Egress',
    'StopEgress',
    {
      egress_id: classSession.recordingEgressId,
    },
    {
      roomRecord: true,
      roomAdmin: true,
    },
  )

  classSession.recordingStatus = 'processing'

  return result
}
