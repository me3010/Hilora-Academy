export const LATE_THRESHOLD_MINUTES = 15
export const DEFAULT_SESSION_MINUTES = 60

export const calculateAbsenceDeduction = ({
  absencesUsedInCycle = 0,
  monthlyAbsenceLimit = 2,
}) => {
  const safeUsed = Math.max(0, Number(absencesUsedInCycle) || 0)
  const safeLimit = Math.max(0, Number(monthlyAbsenceLimit) || 0)
  const nextAbsenceCount = safeUsed + 1
  const withinAllowedLimit = nextAbsenceCount <= safeLimit

  return {
    nextAbsenceCount,
    withinAllowedLimit,
    deductFromBalance: !withinAllowedLimit,
  }
}

export const evaluateAttendanceState = ({
  scheduledStartAt,
  studentJoinedAt,
  teacherJoinedAt,
  studentConfirmed = false,
  teacherConfirmed = false,
  isMakeup = false,
  isAbsent = false,
  lateThresholdMinutes = LATE_THRESHOLD_MINUTES,
  absencesUsedInCycle = 0,
  monthlyAbsenceLimit = 2,
}) => {
  const startMs = new Date(scheduledStartAt).getTime()
  const studentJoinMs = studentJoinedAt
    ? new Date(studentJoinedAt).getTime()
    : null
  const teacherJoinMs = teacherJoinedAt
    ? new Date(teacherJoinedAt).getTime()
    : null

  const studentLateMins = studentJoinMs
    ? Math.max(0, Math.floor((studentJoinMs - startMs) / 60000))
    : 0
  const teacherLateMins = teacherJoinMs
    ? Math.max(0, Math.floor((teacherJoinMs - startMs) / 60000))
    : 0

  const effectiveJoinMs = studentJoinMs || teacherJoinMs
  const lateMinutes = effectiveJoinMs
    ? Math.max(0, Math.floor((effectiveJoinMs - startMs) / 60000))
    : 0

  const isLateOver15Min = lateMinutes > lateThresholdMinutes
  const bothConfirmed = Boolean(studentConfirmed && teacherConfirmed)

  let lateParty = 'none'
  if (studentLateMins > 0 && teacherLateMins > 0) lateParty = 'both'
  else if (studentLateMins > 0) lateParty = 'student'
  else if (teacherLateMins > 0) lateParty = 'teacher'

  if (isMakeup && (isAbsent || !bothConfirmed)) {
    return {
      status: 'absent',
      uiColorCode: 'orange',
      lateMinutes,
      lateParty,
      isLateOver15Min,
      shouldDeductBalance: false,
    }
  }

  if (isAbsent || !bothConfirmed) {
    const deduction = calculateAbsenceDeduction({
      absencesUsedInCycle,
      monthlyAbsenceLimit,
    })

    return {
      status: 'absent',
      uiColorCode: 'red',
      lateMinutes,
      lateParty,
      isLateOver15Min,
      shouldDeductBalance: deduction.deductFromBalance,
      absenceCycle: deduction,
    }
  }

  if (isMakeup) {
    return {
      status: isLateOver15Min ? 'late' : 'present',
      uiColorCode: 'orange',
      lateMinutes,
      lateParty,
      isLateOver15Min,
      shouldDeductBalance: false,
    }
  }

  if (isLateOver15Min) {
    return {
      status: 'late',
      uiColorCode: 'yellow',
      lateMinutes,
      lateParty,
      isLateOver15Min: true,
      shouldDeductBalance: false,
    }
  }

  return {
    status: 'present',
    uiColorCode: 'green',
    lateMinutes,
    lateParty,
    isLateOver15Min: false,
    shouldDeductBalance: false,
  }
}
