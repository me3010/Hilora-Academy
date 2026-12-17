import { runAttendanceScheduleMonitor } from '../services/attendanceSchedule.service.js'
import { createWorker } from './sync.worker.js'

const attendanceScheduleWorker = createWorker(
  'attendance-schedule-queue',
  async (job) =>
    runAttendanceScheduleMonitor({
      now: job.data?.now ? new Date(job.data.now) : new Date(),
      timezone: job.data?.timezone || 'Africa/Cairo',
    }),
  { concurrency: 1 },
)

export default attendanceScheduleWorker
