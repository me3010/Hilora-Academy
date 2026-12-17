import { HTTP_STATUS } from '../config/constants.js'
import { AppError } from './appError.js'

export const formatDateInTimezone = (
  dateInput,
  timezone = 'UTC',
  locale = 'en-US',
) => {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput)
  if (Number.isNaN(date.getTime())) {
    throw new AppError(
      'Invalid date provided for timezone formatting.',
      HTTP_STATUS.BAD_REQUEST,
    )
  }

  let safeTz = timezone
  try {
    Intl.DateTimeFormat(locale, { timeZone: safeTz })
  } catch {
    safeTz = 'UTC'
  }

  const formatted = date.toLocaleString(locale, {
    timeZone: safeTz,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })

  return {
    formatted,
    timezone: safeTz,
    label: `${formatted} (${safeTz})`,
    utcIso: date.toISOString(),
  }
}

export const getHourMinuteInTimezone = (
  date = new Date(),
  timezone = 'UTC',
) => {
  let safeTz = timezone
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: safeTz })
  } catch {
    safeTz = 'UTC'
  }

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)

  const hour = parts.find((p) => p.type === 'hour')?.value || '00'
  const minute = parts.find((p) => p.type === 'minute')?.value || '00'

  return { hour, minute, hhmm: `${hour}:${minute}`, timezone: safeTz }
}

export const isClassStartConflict = (existingClasses, newStartAt, newEndAt) => {
  const start = new Date(newStartAt).getTime()
  const end = new Date(newEndAt).getTime()

  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
    throw new AppError('Invalid class time window.', HTTP_STATUS.BAD_REQUEST)
  }

  return existingClasses.some((cls) => {
    if (['cancelled'].includes(cls.status)) return false
    const existingStart = new Date(cls.startAt).getTime()
    const existingEnd = new Date(cls.endAt).getTime()
    return start < existingEnd && end > existingStart
  })
}
