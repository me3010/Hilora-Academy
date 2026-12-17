const safeTimeZone = (timezone) => {
  const tz = String(timezone || 'UTC').trim() || 'UTC'
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

export const formatDateInTimezone = (dateValue, timezone = 'Africa/Cairo') => {
  const date = new Date(dateValue)
  if (Number.isNaN(date.getTime())) {
    return {
      iso: null,
      label: '',
    }
  }

  const resolvedTz = safeTimeZone(timezone)
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: resolvedTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  return {
    iso: date.toISOString(),
    label: formatter.format(date),
  }
}

export const getHourMinuteInTimezone = (
  dateValue = new Date(),
  timezone = 'Africa/Cairo',
) => {
  const date = new Date(dateValue)
  if (Number.isNaN(date.getTime())) {
    return { hour: 0, minute: 0 }
  }

  const resolvedTz = safeTimeZone(timezone)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: resolvedTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const parts = formatter.formatToParts(date)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0)
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)

  return {
    hour: Number.isFinite(hour) ? hour % 24 : 0,
    minute: Number.isFinite(minute) ? minute % 60 : 0,
  }
}

export const isClassStartConflict = (
  existingClasses = [],
  candidateStartAt,
  candidateEndAt = null,
) => {
  const startMs = new Date(candidateStartAt).getTime()
  if (Number.isNaN(startMs)) return false

  const endMs = candidateEndAt ? new Date(candidateEndAt).getTime() : null
  if (candidateEndAt && Number.isNaN(endMs)) return false

  return (existingClasses || []).some((cls) => {
    if (!cls || cls.status === 'cancelled') return false

    const existingStartMs = new Date(cls.startAt).getTime()
    if (Number.isNaN(existingStartMs)) return false

    const existingEndMs = cls.endAt ? new Date(cls.endAt).getTime() : null

    if (endMs !== null && existingEndMs !== null) {
      return startMs < existingEndMs && endMs > existingStartMs
    }

    if (endMs !== null && existingEndMs === null) {
      return existingStartMs >= startMs && existingStartMs < endMs
    }

    if (endMs === null && existingEndMs !== null) {
      return startMs >= existingStartMs && startMs < existingEndMs
    }

    return startMs === existingStartMs
  })
}
