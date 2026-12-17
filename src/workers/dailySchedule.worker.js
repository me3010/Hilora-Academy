import { User } from '../models/user.model.js'
import { emailQueue } from '../queues/files.queue.js'
import logger from '../services/logger.js'
import { getHourMinuteInTimezone } from '../services/scheduling.service.js'
import { createWorker } from './sync.worker.js'

const getLocalDate = (date, timezone) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  )

  return `${values.year}-${values.month}-${values.day}`
}

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )

const enqueueDailyScheduleEmail = async ({ user, now }) => {
  if (!user?.email) return false

  const timezone = user.timezone || 'UTC'
  const localDate = getLocalDate(now, timezone)
  const title = 'Daily Schedule (7:00 AM)'

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6">
      <p>Hello ${escapeHtml(user.fullName || 'there')},</p>
      <p>Here is your schedule overview for today.</p>
      <p>Timezone: <strong>${escapeHtml(timezone)}</strong></p>
      <p>Date: <strong>${localDate}</strong></p>
      <p>HM Academy</p>
    </div>
  `

  const jobId = `daily-schedule:${user._id}:${localDate}`

  await emailQueue.add(
    'daily-schedule-7am',
    {
      to: user.email,
      subject: `HM Academy - ${title}`,
      title,
      body: 'Here is your schedule overview for today.',
      html,
    },
    {
      jobId,
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 3000,
      },
      removeOnComplete: {
        age: 7 * 24 * 60 * 60,
        count: 10000,
      },
      removeOnFail: {
        age: 30 * 24 * 60 * 60,
        count: 10000,
      },
    },
  )

  return true
}

const dailyScheduleWorker = createWorker(
  'daily-schedule-queue',
  async (job) => {
    const { referenceDate } = job.data || {}

    const now = referenceDate ? new Date(referenceDate) : new Date()

    if (Number.isNaN(now.getTime())) {
      throw new Error('Invalid daily schedule reference date.')
    }

    const activeUsers = await User.find({
      status: 'active',
      role: {
        $in: ['student', 'teacher', 'parent'],
      },
      email: {
        $exists: true,
        $ne: null,
      },
    })
      .select('_id fullName email timezone role')
      .lean()
      .exec()

    const dueUsers = activeUsers.filter((user) => {
      try {
        const { hhmm } = getHourMinuteInTimezone(now, user.timezone || 'UTC')

        return hhmm === '07:00'
      } catch (_error) {
        logger.warn({
          message: 'Invalid timezone for daily schedule.',
          userId: String(user._id),
          timezone: user.timezone,
        })

        return false
      }
    })

    const results = await Promise.allSettled(
      dueUsers.map((user) =>
        enqueueDailyScheduleEmail({
          user,
          now,
        }),
      ),
    )

    const queuedCount = results.filter(
      (result) => result.status === 'fulfilled' && result.value === true,
    ).length

    const failedCount = results.filter(
      (result) => result.status === 'rejected',
    ).length

    logger.info({
      message: 'Daily schedule timezone check completed.',
      jobId: job.id,
      dueUsersCount: dueUsers.length,
      queuedCount,
      failedCount,
    })

    return {
      dueUsersCount: dueUsers.length,
      queuedCount,
      failedCount,
    }
  },
  { concurrency: 2 },
)

export default dailyScheduleWorker
