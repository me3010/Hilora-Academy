import mongoose from 'mongoose'
import { ClassSession } from '../models/classSession.model.js'
import { User } from '../models/user.model.js'
import { emailQueue } from '../queues/files.queue.js'
import logger from '../services/logger.js'
import { createWorker } from './sync.worker.js'

const VALID_STAGES = new Set(['pre_class_30m', 'pre_class_5m', 'class_started'])

const STAGE_COPY = {
  pre_class_30m: {
    title: 'Class starting in 30 minutes',
    body: 'Your upcoming class starts in 30 minutes.',
  },
  pre_class_5m: {
    title: 'Class starting in 5 minutes',
    body: 'Your upcoming class starts in 5 minutes.',
  },
  class_started: {
    title: 'Class has started',
    body: 'Your class session is now live.',
  },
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

const enqueueReminderEmails = async ({
  recipientIds,
  session,
  reminderStage,
  copy,
}) => {
  const uniqueIds = [...new Set(recipientIds.map(String))].filter(
    mongoose.isValidObjectId,
  )

  if (!uniqueIds.length) return 0

  const users = await User.find({
    _id: { $in: uniqueIds },
    status: 'active',
    email: { $exists: true, $ne: null },
  })
    .select('_id email fullName')
    .lean()
    .exec()

  let queuedCount = 0

  for (const user of users) {
    const greetingName = escapeHtml(user.fullName || 'there')
    const classCode = escapeHtml(session.classCode || session._id)

    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6">
        <p>Hello ${greetingName},</p>
        <p>${escapeHtml(copy.body)}</p>
        <p>Class Code: <strong>${classCode}</strong></p>
        <p>HM Academy</p>
      </div>
    `

    const jobId = [
      'class-reminder',
      String(session._id),
      reminderStage,
      String(user._id),
    ].join(':')

    try {
      await emailQueue.add(
        `class-reminder-${reminderStage}`,
        {
          to: user.email,
          subject: `HM Academy - ${copy.title}`,
          title: copy.title,
          body: copy.body,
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

      queuedCount += 1
    } catch (error) {
      logger.error({
        message: 'Failed to queue class reminder.',
        userId: String(user._id),
        classId: String(session._id),
        reminderStage,
        error: error?.message || error,
      })
    }
  }

  return queuedCount
}

const classReminderWorker = createWorker(
  'class-reminder-queue',
  async (job) => {
    const { classId, reminderStage, recipientIds = [] } = job.data || {}

    if (
      !mongoose.isValidObjectId(classId) ||
      !VALID_STAGES.has(reminderStage)
    ) {
      throw new Error('Invalid class reminder payload.')
    }

    if (!Array.isArray(recipientIds) || recipientIds.length > 1000) {
      throw new Error('Invalid class reminder recipients.')
    }

    const session = await ClassSession.findById(classId).lean().exec()

    if (
      !session ||
      ['cancelled', 'completed', 'no_show'].includes(session.status)
    ) {
      return {
        skipped: true,
        classId,
        reminderStage,
      }
    }

    const resolvedRecipients =
      recipientIds.length > 0
        ? recipientIds
        : [
            ...(session.teacherId ? [session.teacherId] : []),
            ...(session.studentIds || []),
          ]

    const queuedCount = await enqueueReminderEmails({
      recipientIds: resolvedRecipients,
      session,
      reminderStage,
      copy: STAGE_COPY[reminderStage],
    })

    logger.info({
      message: 'Class reminders queued.',
      classId,
      reminderStage,
      queuedCount,
      jobId: job.id,
    })

    return {
      classId,
      reminderStage,
      queuedCount,
    }
  },
  { concurrency: 5 },
)

export default classReminderWorker
