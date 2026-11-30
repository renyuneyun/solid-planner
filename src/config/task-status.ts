import { Status } from '@/models/TaskClass'

export const taskStatusOptions = [
  { label: 'In Progress', value: Status.IN_PROGRESS },
  { label: 'Completed', value: Status.COMPLETED },
  { label: 'Ignored', value: Status.IGNORED },
]

export const notStartedStatus = {
  label: 'Not Started',
  value: 'not-started',
} as const

export function getTaskStatusOption(status?: Status) {
  return (
    taskStatusOptions.find(option => option.value === status) ??
    notStartedStatus
  )
}
