import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ConfirmationService from 'primevue/confirmationservice'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import TaskManager from '@/components/TaskManager.vue'
import { Status, TaskClass } from '@/models/TaskClass'
import { useTaskStore } from '@/stores/tasks'

vi.mock('@/composables/useLocalFirstTasks', () => ({
  useLocalFirstTasks: () => ({}),
}))

function openTaskManager() {
  const pinia = createPinia()
  const store = useTaskStore(pinia)
  const wrapper = mount(TaskManager, {
    global: {
      plugins: [pinia, ConfirmationService],
      stubs: ['InputText', 'Button', 'TaskForm', 'ConfirmDialog'],
    },
  })

  return {
    store,
    wrapper,
    taskNames: () =>
      wrapper.findAll('.task-list .task-name').map(row => row.text()),
  }
}

function task(id: string, name: string, status?: Status) {
  return new TaskClass({ id, name, status, addedDate: new Date() })
}

describe('All Tasks status filter', () => {
  let view: ReturnType<typeof openTaskManager>

  afterEach(() => view.wrapper.unmount())

  it('shows matching statuses, including subtasks, and restores the task tree', async () => {
    view = openTaskManager()
    const { store, wrapper, taskNames } = view
    store.addTaskClass(task('parent', 'Plan trip', Status.IN_PROGRESS))
    store.addSubTask('parent', task('child', 'Book tickets', Status.COMPLETED))
    store.addTaskClass(task('ignored', 'Book a car', Status.IGNORED))
    store.addTaskClass(task('unstarted', 'Pack bags'))
    await nextTick()

    expect(taskNames()).toEqual(['Plan trip', 'Book a car', 'Pack bags'])
    await wrapper.get('.task-list .task-expand').trigger('click')
    expect(taskNames()).toEqual([
      'Plan trip',
      'Book tickets',
      'Book a car',
      'Pack bags',
    ])

    const filter = wrapper.get('select#task-status-filter')
    await filter.setValue(Status.COMPLETED)
    expect(taskNames()).toEqual(['Book tickets'])
    await filter.setValue(Status.IN_PROGRESS)
    expect(taskNames()).toEqual(['Plan trip'])
    await filter.setValue(Status.IGNORED)
    expect(taskNames()).toEqual(['Book a car'])
    await filter.setValue('not-started')
    expect(taskNames()).toEqual(['Pack bags'])

    await filter.setValue('all')
    expect(taskNames()).toEqual([
      'Plan trip',
      'Book tickets',
      'Book a car',
      'Pack bags',
    ])
    expect(store.graph.getParentId('child')).toBe('parent')
  })

  it('updates empty results when a task gains the selected status', async () => {
    view = openTaskManager()
    const { store, wrapper, taskNames } = view
    store.addTaskClass(task('task', 'Pack bags', Status.IN_PROGRESS))
    await wrapper.get('select#task-status-filter').setValue(Status.COMPLETED)

    expect(taskNames()).toEqual([])
    expect(wrapper.get('.task-list').text()).toContain('No tasks match')

    store.updateTaskClass(task('task', 'Pack bags', Status.COMPLETED))
    await nextTick()
    expect(taskNames()).toEqual(['Pack bags'])
  })
})
