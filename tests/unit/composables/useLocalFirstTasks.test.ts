import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import '../../mocks/solid-session.mock'
import { setupPinia } from '../../helpers/pinia'
import { useLocalFirstTasks } from '@/composables/useLocalFirstTasks'
import { useTaskStore } from '@/stores/tasks'
import { TaskGraph } from '@/models/TaskGraph'
import { TaskClass, Status } from '@/models/TaskClass'
import { createMockTasks } from '../../mocks/task.mock'
import { createSolidTaskService } from '@/storage/soukai/soukai-storage'
import { findStorage } from '@renyuneyun/solid-helper'
import { sessionState } from '../../mocks/solid-session.mock'

const createSyncServiceMock = () => ({
  getStatus: vi.fn().mockReturnValue('idle'),
  saveLocalTasks: vi.fn(),
  loadLocal: vi.fn().mockResolvedValue([]),
  saveLocal: vi.fn(),
  sync: vi.fn().mockResolvedValue(undefined),
  deleteTask: vi.fn(),
  deleteSubtree: vi.fn(),
  onStatusChange: vi.fn().mockImplementation(() => () => {}),
  setRemoteService: vi.fn(),
  isAutoSyncRunning: vi.fn().mockReturnValue(false),
  startAutoSync: vi.fn(),
  stopAutoSync: vi.fn(),
})

let syncServiceMock = createSyncServiceMock()

const taskStoreMock = {
  taskMap: new Map<string, TaskClass>(),
  graph: new TaskGraph(),
  loadTaskClasses: vi.fn((tasks: TaskClass[], graph: TaskGraph) => {
    taskStoreMock.taskMap = new Map(tasks.map(task => [task.id, task]))
    taskStoreMock.graph = graph
  }),
  addTaskClass: vi.fn((task: TaskClass) => {
    taskStoreMock.taskMap.set(task.id, task)
  }),
  removeTaskClass: vi.fn((taskId: string) => {
    taskStoreMock.taskMap.delete(taskId)
  }),
  updateTaskClass: vi.fn((task: TaskClass) => {
    taskStoreMock.taskMap.set(task.id, task)
  }),
  convertTasksToGraph: vi.fn((tasks: TaskClass[]) => {
    const graph = TaskGraph.fromTasks(tasks)
    return { taskClasses: tasks, graph }
  }),
  get tasks() {
    return [...taskStoreMock.taskMap.values()]
  },
  moveTask: vi.fn(),
}

const resetTaskStoreMock = () => {
  taskStoreMock.taskMap = new Map()
  taskStoreMock.graph = new TaskGraph()
}

vi.mock('@/stores/tasks', () => ({
  useTaskStore: () => taskStoreMock,
}))

vi.mock('@/storage/local/indexeddb-storage', () => ({
  getIndexedDBStorage: vi.fn(() => ({})),
}))

vi.mock('@/storage/sync/sync-service', () => ({
  getSyncService: vi.fn(() => syncServiceMock),
}))

const flushPromises = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

const authenticateSession = () => {
  sessionState.webid = 'https://user.example/profile#me'
  sessionState.session = { fetch: vi.fn() as unknown as typeof fetch }
}

const createServiceMock = (tasks: TaskClass[] = []) => ({
  loadTasksAsTaskClasses: vi.fn().mockResolvedValue({
    taskClasses: tasks,
    graph: TaskGraph.fromTasks(tasks),
  }),
  saveTaskClasses: vi.fn(),
  saveTaskClass: vi.fn(),
  deleteTask: vi.fn(),
})

describe('useLocalFirstTasks', () => {
  const createSolidTaskServiceMock =
    createSolidTaskService as unknown as ReturnType<typeof vi.fn>
  const findStorageMock = findStorage as unknown as ReturnType<typeof vi.fn>

  let scope: ReturnType<typeof effectScope>
  const useInScope = () => scope.run(useLocalFirstTasks)!

  afterEach(() => scope.stop())

  beforeEach(() => {
    scope = effectScope()
    setupPinia()
    sessionState.webid = null
    sessionState.session = null
    vi.clearAllMocks()
    syncServiceMock = createSyncServiceMock()
    resetTaskStoreMock()
  })

  it('initializes service and loads tasks when authenticated', async () => {
    authenticateSession()

    const tasks = createMockTasks(2)
    const serviceMock = createServiceMock(tasks)

    findStorageMock.mockResolvedValue('https://storage.example/')
    createSolidTaskServiceMock.mockReturnValue(serviceMock)

    syncServiceMock.loadLocal.mockResolvedValue(tasks)

    useInScope()

    await nextTick()
    await flushPromises()

    const store = useTaskStore()

    expect(findStorageMock).toHaveBeenCalledWith(
      'https://user.example/profile#me',
    )
    expect(createSolidTaskServiceMock).toHaveBeenCalledWith(
      'https://storage.example/',
      sessionState.session!.fetch,
      expect.any(Function),
    )
    expect(syncServiceMock.setRemoteService).toHaveBeenCalledWith(serviceMock)
    expect(syncServiceMock.loadLocal).toHaveBeenCalled()
    expect(store.tasks).toHaveLength(2)
  })

  it('adds a task and saves it through the service', async () => {
    authenticateSession()

    const serviceMock = createServiceMock()

    findStorageMock.mockResolvedValue('https://storage.example/')
    createSolidTaskServiceMock.mockReturnValue(serviceMock)

    syncServiceMock.loadLocal.mockResolvedValue([])

    const localFirst = useInScope()

    await nextTick()
    await flushPromises()

    const newTask = new TaskClass({
      id: 'task-1',
      name: 'Task 1',
      addedDate: new Date('2024-01-01'),
      status: Status.IN_PROGRESS,
    })

    await localFirst.addTask(newTask)

    const store = useTaskStore()
    expect(store.taskMap.has('task-1')).toBe(true)
    expect(syncServiceMock.saveLocal).toHaveBeenCalledWith(newTask)
    expect(syncServiceMock.sync).toHaveBeenCalled()
  })

  it('removes a task and deletes it from the service', async () => {
    authenticateSession()

    const serviceMock = createServiceMock()

    findStorageMock.mockResolvedValue('https://storage.example/')
    createSolidTaskServiceMock.mockReturnValue(serviceMock)

    syncServiceMock.loadLocal.mockResolvedValue([])

    const localFirst = useInScope()

    await nextTick()
    await flushPromises()

    const store = useTaskStore()
    const task = new TaskClass({
      id: 'task-2',
      name: 'Task 2',
      addedDate: new Date('2024-01-02'),
      status: Status.IN_PROGRESS,
    })
    task.fullId = 'https://storage.example/planner/tasks/task-2'

    store.addTaskClass(task)

    await localFirst.removeTask(task)

    expect(taskStoreMock.removeTaskClass).toHaveBeenCalledWith('task-2')
    expect(syncServiceMock.deleteTask).toHaveBeenCalledWith(task.fullId)
  })

  it('loads tasks on initialization without authentication', async () => {
    const tasks = createMockTasks(1)

    syncServiceMock.loadLocal.mockResolvedValue(tasks)

    useInScope()

    await nextTick()
    await flushPromises()

    const store = useTaskStore()
    expect(store.tasks).toHaveLength(1)
    expect(syncServiceMock.loadLocal).toHaveBeenCalled()
  })

  it('reloads a stale snapshot after a second view saves an edit', async () => {
    const [original] = createMockTasks(1)
    const localFirst = useInScope()
    const otherView = useInScope()
    await flushPromises()

    let resolveRead!: (tasks: TaskClass[]) => void
    syncServiceMock.loadLocal.mockImplementationOnce(
      () =>
        new Promise<TaskClass[]>(resolve => {
          resolveRead = resolve
        }),
    )
    const read = localFirst.loadTasks()

    const edited = new TaskClass({
      id: original.id,
      name: 'Edited',
      addedDate: original.addedDate,
    })
    await otherView.updateTask(edited)
    syncServiceMock.loadLocal.mockResolvedValue([edited])
    resolveRead([original])
    await read

    expect(useTaskStore().taskMap.get(original.id)?.name).toBe('Edited')
  })

  it('clears a previously loaded list when the latest storage read is empty', async () => {
    syncServiceMock.loadLocal.mockResolvedValueOnce(createMockTasks(1))
    const localFirst = useInScope()
    await flushPromises()

    await localFirst.loadTasks()

    expect(useTaskStore().tasks).toEqual([])
  })

  it('deletes a new task from local storage before it has a Pod URL', async () => {
    const localFirst = useInScope()
    await flushPromises()
    const task = new TaskClass({
      id: 'draft',
      name: 'Draft',
      addedDate: new Date(),
    })
    await localFirst.addTask(task)
    await localFirst.removeTask(task)

    expect(syncServiceMock.deleteTask).toHaveBeenCalledWith('temp:draft')
  })

  it('persists the whole selected subtree before requesting sync', async () => {
    const localFirst = useInScope()
    await flushPromises()
    const [parent, child] = createMockTasks(2)
    parent.childIds = [child.id]
    child.parentId = parent.id
    const store = useTaskStore()
    store.loadTaskClasses([parent, child], TaskGraph.fromTasks([parent, child]))

    await localFirst.removeTask(parent)

    expect(syncServiceMock.deleteSubtree).toHaveBeenCalledWith(
      [
        parent.fullId || `temp:${parent.id}`,
        child.fullId || `temp:${child.id}`,
      ],
      undefined,
    )
  })
})
