import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WeeklyPlannerView from '@/views/WeeklyPlannerView.vue'
import { useTaskStore } from '@/stores/tasks'
import { TaskClass } from '@/models/TaskClass'
import { getWeekDateRange } from '@/utils/priority'

const { addTask, updateTask } = vi.hoisted(() => ({
  addTask: vi.fn(),
  updateTask: vi.fn(),
}))

vi.mock('@/composables/useLocalFirstTasks', () => ({
  useLocalFirstTasks: () => ({ addTask, updateTask }),
}))

describe('Weekly Planner', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn() })
  })

  afterEach(() => vi.unstubAllGlobals())

  function openPlanner(task?: TaskClass, child?: TaskClass) {
    const pinia = createPinia()
    const store = useTaskStore(pinia)
    if (task) store.addTaskClass(task)
    if (task && child) store.addSubTask(task.id, child)
    return mount(WeeklyPlannerView, {
      global: { plugins: [pinia], stubs: ['Button', 'TaskForm', 'RouterLink'] },
    })
  }

  it('captures a trimmed title without requiring dates', async () => {
    const wrapper = openPlanner()
    try {
      await wrapper.get('#weekly-task-name').setValue('  Call the dentist  ')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(addTask).toHaveBeenCalledOnce()
      expect(addTask.mock.calls[0][0]).toMatchObject({
        name: 'Call the dentist',
      })
      expect(addTask.mock.calls[0][0].endDate).toBeFalsy()
      expect(
        (wrapper.get('#weekly-task-name').element as HTMLInputElement).value,
      ).toBe('')
    } finally {
      wrapper.unmount()
    }
  })

  it('moves a postponed task out of focus and allows undo', async () => {
    const wrapper = openPlanner(
      new TaskClass({
        id: 'task',
        name: 'Call the dentist',
        addedDate: new Date(),
        endDate: new Date(Date.now() - 60_000),
      }),
    )
    try {
      await wrapper.get('.focus-section .postpone-btn').trigger('click')
      expect(wrapper.get('.focus-section').text()).not.toContain(
        'Call the dentist',
      )
      expect(wrapper.get('.postponed-section').text()).toContain(
        'Call the dentist',
      )
      await wrapper.get('.undo-action').trigger('click')
      expect(wrapper.get('.focus-section').text()).toContain('Call the dentist')
    } finally {
      wrapper.unmount()
    }
  })
  it('restores a completed task through the visible undo action', async () => {
    const wrapper = openPlanner(
      new TaskClass({
        id: 'task',
        name: 'Call the dentist',
        addedDate: new Date(),
        endDate: new Date(Date.now() - 60_000),
      }),
    )
    try {
      await wrapper.get('.focus-section input[type="checkbox"]').setValue(true)
      await flushPromises()
      expect(wrapper.get('[role="status"]').text()).toBe(
        'Completed: Call the dentist',
      )
      await wrapper.get('.undo-action').trigger('click')
      await flushPromises()
      expect(updateTask).toHaveBeenCalledTimes(2)
      expect(
        (
          wrapper.get('.focus-section input[type="checkbox"]')
            .element as HTMLInputElement
        ).checked,
      ).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows a focused subtask once as its own actionable row', () => {
    const endDate = new Date(Date.now() - 60_000)
    const wrapper = openPlanner(
      new TaskClass({
        id: 'parent',
        name: 'Quarterly report',
        addedDate: new Date(),
        endDate,
      }),
      new TaskClass({
        id: 'child',
        name: 'Send draft',
        addedDate: new Date(),
        endDate,
      }),
    )
    try {
      const rows = wrapper.findAll('.focus-section .task-item-with-context')
      const childRows = rows.filter(
        row => row.get('.task-name').text() === 'Send draft',
      )
      expect(childRows).toHaveLength(1)
      expect(childRows[0].get('.parent-context').text()).toContain(
        'Quarterly report',
      )
      expect(childRows[0].find('.postpone-btn').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('marks last week’s missed target as carryover without explicit deadline styling', () => {
    const wrapper = openPlanner(
      new TaskClass({
        id: 'task',
        name: 'File notes',
        addedDate: getWeekDateRange(-1).start,
      }),
    )
    try {
      const row = wrapper.get('.focus-section .main-task')
      expect(row.text()).toContain('Carried over')
      expect(row.text()).toContain('target passed')
      expect(row.classes()).not.toContain('is-overdue')
    } finally {
      wrapper.unmount()
    }
  })
})
