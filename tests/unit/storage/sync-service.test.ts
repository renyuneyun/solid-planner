import { describe, it, expect, beforeEach, vi } from 'vitest'
import { SyncService } from '@/storage/sync/sync-service'
import type { IndexedDBTaskStorage } from '@/storage/local/indexeddb-storage'
import Task from '@/storage/soukai/Task.model'
import { TaskClass, Status } from '@/models/TaskClass'

// Mock IndexedDB storage
vi.mock('@/storage/local/indexeddb-storage', () => ({
  IndexedDBTaskStorage: vi.fn().mockImplementation(() => ({
    saveTask: vi.fn(),
    getAllTasks: vi.fn().mockResolvedValue([]),
    deleteTask: vi.fn(),
    markAsSynced: vi.fn(),
    remapTask: vi.fn(),
    setLastSyncTime: vi.fn(),
  })),
}))

// Mock Soukai Task model
vi.mock('@/storage/soukai/Task.model', () => ({
  default: vi.fn().mockImplementation(() => ({
    save: vi.fn(),
    url: undefined,
    title: '',
    description: undefined,
    priority: undefined,
    dateCreated: undefined,
    startDate: undefined,
    endDate: undefined,
    status: undefined,
    subTaskUrls: undefined,
    parentTaskUrl: undefined,
    createdAt: undefined,
    updatedAt: undefined,
  })),
}))

describe('SyncService', () => {
  type MockLocalStore = {
    saveTask: ReturnType<typeof vi.fn>
    getAllTasks: ReturnType<typeof vi.fn>
    deleteTask: ReturnType<typeof vi.fn>
    markAsSynced: ReturnType<typeof vi.fn>
    remapTask: ReturnType<typeof vi.fn>
    markAsDeleted: ReturnType<typeof vi.fn>
    setLastSyncTime: ReturnType<typeof vi.fn>
  }

  type MockRemoteService = {
    getTaskContainerUrl: ReturnType<typeof vi.fn>
    fetchTasks: ReturnType<typeof vi.fn>
    deleteTask: ReturnType<typeof vi.fn>
  }

  let syncService: SyncService
  let mockLocalStore: MockLocalStore
  let mockRemoteService: MockRemoteService

  beforeEach(() => {
    mockLocalStore = {
      saveTask: vi.fn(),
      getAllTasks: vi.fn().mockResolvedValue([]),
      deleteTask: vi.fn(),
      markAsSynced: vi.fn(),
      remapTask: vi.fn(),
      markAsDeleted: vi.fn(),
      setLastSyncTime: vi.fn(),
    }

    mockRemoteService = {
      getTaskContainerUrl: vi
        .fn()
        .mockReturnValue('https://pod.example/tasks/'),
      fetchTasks: vi.fn().mockResolvedValue([]),
      deleteTask: vi.fn(),
    }

    syncService = new SyncService(
      mockLocalStore as unknown as IndexedDBTaskStorage,
      mockRemoteService,
    )
  })

  describe('saveLocal with Date/string handling', () => {
    it('should save TaskClass with Date objects to storage', async () => {
      const task = new TaskClass({
        id: 'test-1',
        name: 'Test Task',
        description: 'Test description',
        addedDate: new Date('2026-01-15T10:00:00.000Z'),
        startDate: new Date('2026-01-20T09:00:00.000Z'),
        endDate: new Date('2026-01-25T17:00:00.000Z'),
        status: Status.IN_PROGRESS,
      })
      task.fullId = 'https://example.com/task1'

      await syncService.saveLocal(task)

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith({
        url: 'https://example.com/task1',
        title: 'Test Task',
        description: 'Test description',
        dateCreated: task.addedDate,
        startDate: task.startDate,
        endDate: task.endDate,
        status: Status.IN_PROGRESS,
        subTaskUrls: undefined,
        parentTaskUrl: undefined,
      })
    })

    it('should use temp: URL for tasks without fullId', async () => {
      const task = new TaskClass({
        id: 'temp-123',
        name: 'New Task',
        addedDate: new Date('2026-01-15T10:00:00.000Z'),
      })

      await syncService.saveLocal(task)

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'temp:temp-123',
          title: 'New Task',
        }),
      )
    })

    it('should convert childIds array to plain array', async () => {
      const task = new TaskClass({
        id: 'parent-1',
        name: 'Parent Task',
        addedDate: new Date('2026-01-15T10:00:00.000Z'),
      })
      task.fullId = 'https://example.com/parent'
      task.childIds = [
        'https://example.com/child1',
        'https://example.com/child2',
      ]

      await syncService.saveLocal(task)

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          subTaskUrls: [
            'https://example.com/child1',
            'https://example.com/child2',
          ],
        }),
      )
    })

    it('should handle empty childIds', async () => {
      const task = new TaskClass({
        id: 'task-1',
        name: 'Solo Task',
        addedDate: new Date('2026-01-15T10:00:00.000Z'),
      })
      task.fullId = 'https://example.com/solo'

      await syncService.saveLocal(task)

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          subTaskUrls: undefined,
        }),
      )
    })

    it('should include parentTaskUrl if set', async () => {
      const task = new TaskClass({
        id: 'child-1',
        name: 'Child Task',
        addedDate: new Date('2026-01-15T10:00:00.000Z'),
      })
      task.fullId = 'https://example.com/child'
      task.parentId = 'https://example.com/parent'

      await syncService.saveLocal(task)

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          parentTaskUrl: 'https://example.com/parent',
        }),
      )
    })
  })

  describe('sync - URL remapping', () => {
    it('should update temp: URLs to real URLs after creating in remote', async () => {
      const localTask = {
        url: 'temp:123',
        title: 'New Task',
        description: 'Created offline',
        dateCreated: '2026-01-15T10:00:00.000Z', // ISO string from IndexedDB
        startDate: '2026-01-20T09:00:00.000Z',
        endDate: undefined,
        status: 'pending',
        subTaskUrls: undefined,
        parentTaskUrl: undefined,
        lastModified: '2026-01-15T10:05:00.000Z',
        syncStatus: 'pending' as const,
      }

      mockLocalStore.getAllTasks.mockResolvedValue([localTask])

      // Mock remote task creation
      const mockRemoteTask = new Task()
      mockRemoteTask.url = 'https://pod.example/tasks/real-id-123'
      mockRemoteTask.title = 'New Task'
      mockRemoteTask.save = vi.fn().mockImplementation(() => {
        mockRemoteTask.url = 'https://pod.example/tasks/real-id-123'
        return Promise.resolve()
      })

      vi.mocked(Task).mockReturnValue(mockRemoteTask)

      await syncService.sync()

      expect(mockLocalStore.remapTask).toHaveBeenCalledWith(
        localTask,
        'https://pod.example/tasks/real-id-123',
      )
    })

    it('should handle multiple temp tasks being updated', async () => {
      const localTasks = [
        {
          url: 'temp:abc',
          title: 'Task A',
          dateCreated: '2026-01-15T10:00:00.000Z',
          lastModified: '2026-01-15T10:05:00.000Z',
          syncStatus: 'pending' as const,
        },
        {
          url: 'temp:def',
          title: 'Task B',
          dateCreated: '2026-01-15T11:00:00.000Z',
          lastModified: '2026-01-15T11:05:00.000Z',
          syncStatus: 'pending' as const,
        },
      ]

      mockLocalStore.getAllTasks.mockResolvedValue(localTasks)

      let callCount = 0
      const TaskConstructor = vi.mocked(Task)
      TaskConstructor.mockImplementation(() => {
        const mockTask = {
          url: `https://pod.example/tasks/real-${callCount++}`,
          title: '',
          save: vi.fn().mockResolvedValue(undefined),
        } as unknown as Task
        return mockTask
      })

      await syncService.sync()

      expect(mockLocalStore.remapTask.mock.calls).toEqual([
        [localTasks[0], 'https://pod.example/tasks/real-0'],
        [localTasks[1], 'https://pod.example/tasks/real-1'],
      ])
    })
  })

  describe('sync - Phase 2: pull remote tasks', () => {
    it('should add remote tasks to local storage with dates preserved', async () => {
      const remoteTask = new Task()
      remoteTask.url = 'https://example.com/remote-task'
      remoteTask.title = 'Remote Task'
      remoteTask.description = 'From server'
      remoteTask.priority = 3
      remoteTask.dateCreated = new Date('2026-01-10T08:00:00.000Z')
      remoteTask.startDate = new Date('2026-01-15T09:00:00.000Z')
      remoteTask.endDate = new Date('2026-01-20T17:00:00.000Z')
      remoteTask.status = 'active'
      remoteTask.subTaskUrls = ['https://example.com/sub1']
      remoteTask.parentTaskUrl = 'https://example.com/parent'

      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])
      mockLocalStore.getAllTasks.mockResolvedValue([])

      await syncService.sync()

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        {
          url: 'https://example.com/remote-task',
          title: 'Remote Task',
          description: 'From server',
          priority: 3,
          dateCreated: remoteTask.dateCreated,
          startDate: remoteTask.startDate,
          endDate: remoteTask.endDate,
          status: 'active',
          subTaskUrls: ['https://example.com/sub1'],
          parentTaskUrl: 'https://example.com/parent',
        },
        { expected: undefined },
      )
    })
  })

  describe('loadLocal with Date conversion', () => {
    it('should convert ISO strings from IndexedDB to Date objects', async () => {
      const storedTasks = [
        {
          url: 'https://example.com/task1',
          title: 'Stored Task',
          description: 'From IndexedDB',
          dateCreated: '2026-01-15T10:00:00.000Z', // ISO string
          startDate: '2026-01-20T09:00:00.000Z',
          endDate: '2026-01-25T17:00:00.000Z',
          status: 'active',
          subTaskUrls: ['https://example.com/sub1'],
          parentTaskUrl: 'https://example.com/parent',
          lastModified: '2026-01-15T10:05:00.000Z',
          syncStatus: 'synced' as const,
        },
      ]

      mockLocalStore.getAllTasks.mockResolvedValue(storedTasks)

      const tasks = await syncService.loadLocal()

      expect(tasks).toHaveLength(1)
      const task = tasks[0]

      // Should be TaskClass instances with Date objects
      expect(task).toBeInstanceOf(TaskClass)
      expect(task.name).toBe('Stored Task')
      expect(task.description).toBe('From IndexedDB')
      expect(task.addedDate).toBeInstanceOf(Date)
      expect(task.addedDate?.toISOString()).toBe('2026-01-15T10:00:00.000Z')
      expect(task.startDate).toBeInstanceOf(Date)
      expect(task.startDate?.toISOString()).toBe('2026-01-20T09:00:00.000Z')
      expect(task.endDate).toBeInstanceOf(Date)
      expect(task.fullId).toBe('https://example.com/task1')
      expect(task.childIds).toEqual(['https://example.com/sub1'])
      expect(task.parentId).toBe('https://example.com/parent')
    })

    it('should handle tasks without dates', async () => {
      const storedTasks = [
        {
          url: 'https://example.com/task2',
          title: 'No Dates',
          dateCreated: undefined,
          startDate: undefined,
          endDate: undefined,
          lastModified: '2026-01-15T10:00:00.000Z',
          syncStatus: 'synced' as const,
        },
      ]

      mockLocalStore.getAllTasks.mockResolvedValue(storedTasks)

      const tasks = await syncService.loadLocal()

      expect(tasks).toHaveLength(1)
      const task = tasks[0]

      expect(task.name).toBe('No Dates')
      expect(task.addedDate).toBeInstanceOf(Date) // Default to current date
      expect(task.startDate).toBeUndefined()
      expect(task.endDate).toBeUndefined()
    })

    it('should convert plain array childIds', async () => {
      const storedTasks = [
        {
          url: 'https://example.com/parent',
          title: 'Parent',
          subTaskUrls: ['child1', 'child2', 'child3'],
          lastModified: '2026-01-15T10:00:00.000Z',
          syncStatus: 'synced' as const,
        },
      ]

      mockLocalStore.getAllTasks.mockResolvedValue(storedTasks)

      const tasks = await syncService.loadLocal()

      expect(tasks[0].childIds).toEqual(['child1', 'child2', 'child3'])
      // Should be a plain array, not a proxy
      expect(Array.isArray(tasks[0].childIds)).toBe(true)
    })
  })

  describe('conflict resolution strategies', () => {
    const makeLocalTask = (overrides = {}) => ({
      url: 'https://pod.example/tasks/task-1',
      title: 'Local Title',
      description: 'local desc',
      lastModified: '2026-01-20T10:00:00.000Z', // newer
      syncStatus: 'pending' as const,
      ...overrides,
    })

    const makeRemoteTask = () => {
      const t = new Task()
      t.url = 'https://pod.example/tasks/task-1'
      t.title = 'Remote Title'
      t.description = 'remote desc'
      t.updatedAt = new Date('2026-01-15T10:00:00.000Z') // older
      t.save = vi.fn().mockResolvedValue(undefined)
      return t
    }

    it('local-wins: always pushes local to remote regardless of timestamps', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'local-wins',
      )
      const localTask = makeLocalTask()
      const remoteTask = makeRemoteTask()
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])

      await service.sync()

      expect(remoteTask.save).toHaveBeenCalled()
      expect(remoteTask.title).toBe('Local Title')
    })

    it('remote-wins: always pulls remote to local regardless of timestamps', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'remote-wins',
      )
      const localTask = makeLocalTask()
      const remoteTask = makeRemoteTask()
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])

      await service.sync()

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pod.example/tasks/task-1',
          title: 'Remote Title',
        }),
        { expected: localTask },
      )
    })

    it('last-write-wins: pushes local when local is newer', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'last-write-wins',
      )
      const localTask = makeLocalTask({
        lastModified: '2026-01-20T10:00:00.000Z',
      })
      const remoteTask = makeRemoteTask() // updatedAt 2026-01-15 (older)
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])

      await service.sync()

      expect(remoteTask.save).toHaveBeenCalled()
      expect(remoteTask.title).toBe('Local Title')
    })

    it('last-write-wins: pulls remote when remote is newer', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'last-write-wins',
      )
      const localTask = makeLocalTask({
        lastModified: '2026-01-10T10:00:00.000Z',
      }) // older
      const remoteTask = makeRemoteTask()
      remoteTask.updatedAt = new Date('2026-01-20T10:00:00.000Z') // newer
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])

      await service.sync()

      expect(mockLocalStore.saveTask).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pod.example/tasks/task-1',
          title: 'Remote Title',
        }),
        { expected: localTask },
      )
    })

    it('local-wins: recreates task remotely when pending local is deleted remotely', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'local-wins',
      )
      const localTask = makeLocalTask({ syncStatus: 'pending' as const })
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([]) // deleted remotely

      const mockCreatedTask = new Task()
      mockCreatedTask.url = 'https://pod.example/tasks/new-id'
      mockCreatedTask.save = vi.fn().mockResolvedValue(undefined)
      vi.mocked(Task).mockReturnValue(mockCreatedTask)

      await service.sync()

      // Task was recreated remotely
      expect(mockCreatedTask.save).toHaveBeenCalled()
      expect(mockLocalStore.remapTask).toHaveBeenCalledWith(
        localTask,
        'https://pod.example/tasks/new-id',
      )
    })

    it('remote-wins: deletes locally when pending local is deleted remotely', async () => {
      const service = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'remote-wins',
      )
      const localTask = makeLocalTask({ syncStatus: 'pending' as const })
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([]) // deleted remotely

      await service.sync()

      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(
        localTask.url,
        localTask,
      )
    })
  })

  describe('sync - Phase 1: delete-conflict handling', () => {
    it('should delete a synced task exactly once when it no longer exists remotely', async () => {
      const localTask = {
        url: 'https://pod.example/tasks/gone-task',
        title: 'Gone Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'synced' as const,
      }

      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([]) // not in remote

      await syncService.sync()

      // Should delete exactly once with the correct URL
      expect(mockLocalStore.deleteTask).toHaveBeenCalledTimes(1)
      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(
        'https://pod.example/tasks/gone-task',
        localTask,
      )
    })

    it('should delete a pending task once when it no longer exists remotely (remote-wins)', async () => {
      const remoteWinsService = new SyncService(
        mockLocalStore as unknown as IndexedDBTaskStorage,
        mockRemoteService,
        'remote-wins',
      )
      const localTask = {
        url: 'https://pod.example/tasks/pending-task',
        title: 'Pending Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'pending' as const,
      }

      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockResolvedValue([]) // not in remote

      await remoteWinsService.sync()

      expect(mockLocalStore.deleteTask).toHaveBeenCalledTimes(1)
      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(
        'https://pod.example/tasks/pending-task',
        localTask,
      )
    })
  })

  describe('deleteTask - soft-delete tombstone', () => {
    it('deletes temp: tasks immediately without tombstone', async () => {
      await syncService.deleteTask('temp:abc123')

      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith('temp:abc123')
      expect(mockLocalStore.markAsDeleted).not.toHaveBeenCalled()
    })

    it('persists a synced task tombstone without waiting on the Pod', async () => {
      await syncService.deleteTask('https://pod.example/tasks/task-1')

      expect(mockLocalStore.markAsDeleted).toHaveBeenCalledWith(
        'https://pod.example/tasks/task-1',
      )
      expect(mockRemoteService.deleteTask).not.toHaveBeenCalled()
      expect(mockLocalStore.deleteTask).not.toHaveBeenCalled()
    })
  })

  describe('sync - Phase 1a: tombstone flushing', () => {
    it('deletes remote task and cleans up tombstone during sync', async () => {
      const tombstone = {
        url: 'https://pod.example/tasks/deleted-task',
        title: 'Deleted Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'deleted' as const,
      }
      mockLocalStore.getAllTasks.mockResolvedValue([tombstone])
      mockRemoteService.fetchTasks.mockResolvedValue([])

      await syncService.sync()

      expect(mockRemoteService.deleteTask).toHaveBeenCalledWith(
        'https://pod.example/tasks/deleted-task',
      )
      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(
        'https://pod.example/tasks/deleted-task',
        tombstone,
      )
    })

    it('keeps tombstone when remote deletion fails during sync', async () => {
      const tombstone = {
        url: 'https://pod.example/tasks/deleted-task',
        title: 'Deleted Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'deleted' as const,
      }
      mockLocalStore.getAllTasks.mockResolvedValue([tombstone])
      mockRemoteService.fetchTasks.mockResolvedValue([])
      mockRemoteService.deleteTask.mockRejectedValue(new Error('Network error'))

      await expect(syncService.sync()).rejects.toThrow('Network error')
      expect(mockLocalStore.deleteTask).not.toHaveBeenCalled()
      expect(mockLocalStore.setLastSyncTime).not.toHaveBeenCalled()
      expect(syncService.getStatus()).toBe('error')

      mockRemoteService.deleteTask.mockResolvedValue(undefined)
      await syncService.sync()

      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(
        tombstone.url,
        tombstone,
      )
      expect(syncService.getStatus()).toBe('idle')
    })

    it('skips tombstones when pulling remote tasks (prevents resurrection)', async () => {
      const tombstone = {
        url: 'https://pod.example/tasks/deleted-task',
        title: 'Deleted Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'deleted' as const,
      }
      // remote deletion succeeds; remote also still returns the task (race condition)
      const remoteTask = new Task()
      remoteTask.url = 'https://pod.example/tasks/deleted-task'
      remoteTask.title = 'Deleted Task'
      remoteTask.save = vi.fn()

      mockLocalStore.getAllTasks.mockResolvedValue([tombstone])
      mockRemoteService.fetchTasks.mockResolvedValue([remoteTask])
      mockRemoteService.deleteTask.mockResolvedValue(undefined)

      await syncService.sync()

      // Task was deleted remotely; should not be saved back to local
      expect(mockLocalStore.saveTask).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pod.example/tasks/deleted-task',
        }),
      )
    })
  })

  describe('fetch failure safety', () => {
    it('preserves tasks from a different Pod when the active Pod is empty', async () => {
      const tasks = (['synced', 'pending', 'deleted'] as const).map(
        syncStatus => ({
          url: `https://previous-pod.example/tasks/${syncStatus}`,
          title: 'Previous Pod task',
          lastModified: '2026-01-10T10:00:00.000Z',
          syncStatus,
        }),
      )
      mockLocalStore.getAllTasks.mockResolvedValue(tasks)
      await syncService.sync()

      expect(mockLocalStore.deleteTask).not.toHaveBeenCalled()
      expect(mockLocalStore.remapTask).not.toHaveBeenCalled()
      expect(mockRemoteService.deleteTask).not.toHaveBeenCalled()
    })

    it('does not delete or modify local tasks when the remote fetch fails', async () => {
      const localTask = {
        url: 'https://pod.example/tasks/task-1',
        title: 'Local Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'synced' as const,
      }
      mockLocalStore.getAllTasks.mockResolvedValue([localTask])
      mockRemoteService.fetchTasks.mockRejectedValue(new Error('parse error'))

      await expect(syncService.sync()).rejects.toThrow('parse error')

      expect(mockLocalStore.deleteTask).not.toHaveBeenCalled()
      expect(mockLocalStore.saveTask).not.toHaveBeenCalled()
      expect(syncService.getStatus()).toBe('error')
    })
  })

  describe('write serialization', () => {
    it('sends an independent edit when another task rejects its update', async () => {
      const firstUrl = 'https://pod.example/tasks/first'
      const secondUrl = 'https://pod.example/tasks/second'
      const tasks = [firstUrl, secondUrl].map(url => ({
        url,
        title: 'Edited task',
        lastModified: '2026-01-20T10:00:00.000Z',
        syncStatus: 'pending' as const,
      }))
      const first = {
        url: firstUrl,
        save: vi.fn().mockRejectedValue(new Error('Task is read-only')),
      }
      const second = {
        url: secondUrl,
        save: vi.fn().mockResolvedValue(undefined),
      }
      mockLocalStore.getAllTasks.mockResolvedValue(tasks)
      mockRemoteService.fetchTasks.mockResolvedValue([first, second])

      await expect(syncService.sync()).rejects.toThrow('Task is read-only')

      expect(second.save).toHaveBeenCalledTimes(1)
      expect(mockLocalStore.markAsSynced.mock.calls).toEqual([[tasks[1]]])
    })

    it('pushes an edit saved after an active sync took its local snapshot', async () => {
      const firstUrl = 'https://pod.example/tasks/first'
      const secondUrl = 'https://pod.example/tasks/second'
      const lastModified = '2026-01-20T10:00:00.000Z'
      const localTasks = new Map([
        [
          firstUrl,
          {
            url: firstUrl,
            title: 'Edited first',
            lastModified,
            syncStatus: 'pending',
          },
        ],
        [
          secondUrl,
          {
            url: secondUrl,
            title: 'Original second',
            lastModified,
            syncStatus: 'synced',
          },
        ],
      ])
      mockLocalStore.getAllTasks.mockImplementation(async () =>
        [...localTasks.values()].map(task => ({ ...task })),
      )
      mockLocalStore.saveTask.mockImplementation(async task => {
        localTasks.set(task.url, {
          ...task,
          lastModified,
          syncStatus: 'pending',
        })
      })
      mockLocalStore.markAsSynced.mockImplementation(async task => {
        localTasks.get(task.url)!.syncStatus = 'synced'
      })

      let releaseFirstSave!: () => void
      let notifyFirstSave!: () => void
      const firstSaveStarted = new Promise<void>(resolve => {
        notifyFirstSave = resolve
      })
      const firstRemote = {
        url: firstUrl,
        save: vi.fn(
          () =>
            new Promise<void>(resolve => {
              releaseFirstSave = resolve
              notifyFirstSave()
            }),
        ),
      }
      const secondRemote = {
        url: secondUrl,
        title: 'Original second',
        save: vi.fn().mockResolvedValue(undefined),
      }
      mockRemoteService.fetchTasks.mockResolvedValue([
        firstRemote,
        secondRemote,
      ])

      const firstSync = syncService.sync()
      await firstSaveStarted
      const secondEdit = new TaskClass({
        id: 'second',
        name: 'Edited second',
        addedDate: new Date(),
      })
      secondEdit.fullId = secondUrl
      await syncService.saveLocal(secondEdit)
      const followUpSync = syncService.sync()
      expect(secondRemote.save).not.toHaveBeenCalled()
      releaseFirstSave()
      await Promise.all([firstSync, followUpSync])

      expect(firstRemote.save).toHaveBeenCalledTimes(1)
      expect(secondRemote.title).toBe('Edited second')
      expect(secondRemote.save).toHaveBeenCalledTimes(1)
      expect(localTasks.get(secondUrl)?.syncStatus).toBe('synced')
    })

    it('commits the tombstone locally while a Pod fetch is outstanding', async () => {
      let releaseFetch!: (tasks: Task[]) => void
      mockRemoteService.fetchTasks.mockReturnValue(
        new Promise<Task[]>(resolve => {
          releaseFetch = resolve
        }),
      )
      const url = 'https://pod.example/tasks/task-1'
      const tombstone = {
        url,
        title: 'Deleted Task',
        lastModified: '2026-01-10T10:00:00.000Z',
        syncStatus: 'deleted' as const,
      }

      const sync = syncService.sync()
      await syncService.deleteTask(url)

      expect(mockLocalStore.markAsDeleted).toHaveBeenCalledWith(url)
      expect(mockRemoteService.deleteTask).not.toHaveBeenCalled()

      mockLocalStore.getAllTasks.mockResolvedValue([tombstone])
      releaseFetch([])
      await sync

      expect(mockRemoteService.deleteTask).toHaveBeenCalledWith(url)
      expect(mockLocalStore.deleteTask).toHaveBeenCalledWith(url, tombstone)
    })
  })

  describe('sync status management', () => {
    it('does not process local tasks when signed out during the remote fetch', async () => {
      let resolveFetch!: () => void
      let notifyFetch!: () => void
      const fetchStarted = new Promise<void>(resolve => {
        notifyFetch = resolve
      })
      mockRemoteService.fetchTasks.mockImplementation(
        () =>
          new Promise(resolve => {
            resolveFetch = () => resolve([])
            notifyFetch()
          }),
      )

      const sync = syncService.sync()
      await fetchStarted
      syncService.setRemoteService(null)
      resolveFetch()
      await sync

      expect(mockLocalStore.getAllTasks).not.toHaveBeenCalled()
      expect(syncService.getStatus()).toBe('offline')
    })

    it('should update status to syncing during sync', async () => {
      const statusChanges: string[] = []
      syncService.onStatusChange(status => statusChanges.push(status))

      const syncPromise = syncService.sync()

      expect(syncService.getStatus()).toBe('syncing')

      await syncPromise

      expect(statusChanges).toContain('syncing')
      expect(statusChanges).toContain('idle')
    })

    it('should update status to offline when no remote service', async () => {
      syncService.setRemoteService(null)

      await syncService.sync()

      expect(syncService.getStatus()).toBe('offline')
    })

    it('should update status to error on sync failure', async () => {
      mockRemoteService.fetchTasks.mockRejectedValue(new Error('Network error'))

      await expect(syncService.sync()).rejects.toThrow('Network error')

      expect(syncService.getStatus()).toBe('error')
      expect(syncService.getLastError()?.message).toBe('Network error')
    })
  })
})
