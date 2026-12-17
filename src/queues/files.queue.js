import { createQueue } from './sync.queue.js'

export const dailyScheduleQueue = createQueue('daily-schedule-queue')

export const classReminderQueue = createQueue('class-reminder-queue')

export const sessionMonitorQueue = createQueue('session-monitor-queue')

export const moderationBanQueue = createQueue('moderation-ban-queue', {
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: false,
  },
})

export const emailQueue = createQueue('email-queue')

export const subscriptionSyncQueue = createQueue('subscription-sync-queue')

export const attendanceScheduleQueue = createQueue('attendance-schedule-queue')
