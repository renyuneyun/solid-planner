import type { SolidTaskService } from '../soukai/soukai-storage'
import type {
  IndexedDBTaskStorage,
  StoredTask,
} from '../local/indexeddb-storage'
import Task from '../soukai/Task.model'
import { isSolidFetchError } from '../soukai/rate-limit-fetch'
import { TaskClass, Status } from '@/models/TaskClass'

/**
 * Interface for remote task service (duck typing for flexibility)
 */
interface RemoteTaskService {
  createTask?(): Task
  getTaskContainerUrl(): string
  fetchTasks(): Promise<Task[]>
  deleteTask(taskUrl: string): Promise<void>
}

/**
 * Sync status for tracking synchronization state
 */
export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline'

/**
 * Sync conflict resolution strategy
 */
export type ConflictResolution =
  | 'local-wins'
  | 'remote-wins'
  | 'last-write-wins'

/**
 * Redesigned sync service using proper three-way merge
 * Handles multi-device scenarios with tombstones and uniform conflict resolution
 */
export class SyncService {
  private syncStatus: SyncStatus = 'idle'
  private lastError: Error | null = null
  private syncInterval: number | null = null
  private listeners: Set<(status: SyncStatus) => void> = new Set()
  private syncPromise: Promise<void> | null = null
  private syncRequested = false
  private remappedUrls = new Map<string, string>()

  constructor(
    private localStore: IndexedDBTaskStorage,
    private remoteService: RemoteTaskService | null,
    private conflictResolution: ConflictResolution = 'local-wins',
  ) {}

  /**
   * Set remote service (after authentication)
   */
  setRemoteService(service: RemoteTaskService | SolidTaskService | null) {
    if (service && service !== this.remoteService && this.syncPromise) {
      this.syncRequested = true
    }
    this.remoteService = service
  }

  /**
   * Get current sync status
   */
  getStatus(): SyncStatus {
    return this.syncStatus
  }

  /**
   * Get last sync error
   */
  getLastError(): Error | null {
    return this.lastError
  }

  /**
   * Subscribe to sync status changes
   */
  onStatusChange(callback: (status: SyncStatus) => void) {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  /**
   * Update sync status and notify listeners
   */
  private updateStatus(status: SyncStatus) {
    this.syncStatus = status
    this.listeners.forEach(listener => listener(status))
  }

  /**
   * Save task locally (optimistic update)
   * Converts reactive proxy values to plain values for IndexedDB
   */
  async saveLocal(task: TaskClass): Promise<void> {
    await this.localStore.saveTask(this.toLocalTask(task))
  }

  async saveLocalTasks(tasks: TaskClass[]): Promise<void> {
    await this.localStore.saveTasks(tasks.map(task => this.toLocalTask(task)))
  }

  private toLocalTask(task: TaskClass) {
    return {
      url: this.resolveTaskUrl(task.fullId || `temp:${task.id}`),
      title: task.name,
      description: task.description,
      dateCreated: task.addedDate,
      startDate: task.startDate,
      endDate: task.endDate,
      status: task.status,
      // Convert array to plain array to avoid proxy cloning issues
      subTaskUrls: task.childIds.length > 0 ? [...task.childIds] : undefined,
      parentTaskUrl: task.parentId,
    }
  }

  /**
   * Load all tasks from local storage, excluding soft-deleted tombstones
   */
  async loadLocal(): Promise<TaskClass[]> {
    const localTasks = await this.localStore.getAllTasks()

    return localTasks
      .filter(task => task.syncStatus !== 'deleted')
      .map(task => {
        const taskClass = new TaskClass({
          id: this.extractIdFromUrl(task.url),
          name: task.title,
          description: task.description,
          addedDate: task.dateCreated ? new Date(task.dateCreated) : new Date(),
          startDate: task.startDate ? new Date(task.startDate) : undefined,
          endDate: task.endDate ? new Date(task.endDate) : undefined,
          status: task.status as Status | undefined,
        })
        taskClass.fullId = task.url
        if (task.subTaskUrls && task.subTaskUrls.length > 0) {
          // Ensure plain array
          taskClass.childIds = [...task.subTaskUrls]
        }
        if (task.parentTaskUrl) {
          taskClass.parentId = task.parentTaskUrl
        }
        return taskClass
      })
  }

  /**
   * Sync tasks between local and remote storage
   * Uses three-way merge: local, remote, and sync status
   * Properly handles deletions and multi-device conflicts
   */
  sync(): Promise<void> {
    if (!this.remoteService && !this.syncPromise) {
      this.updateStatus('offline')
      return Promise.resolve()
    }
    this.syncRequested = true
    if (!this.syncPromise) {
      this.syncPromise = Promise.resolve().then(() => this.runRequestedSyncs())
      this.updateStatus('syncing')
    }
    return this.syncPromise
  }

  private async runRequestedSyncs(): Promise<void> {
    try {
      while (this.syncRequested && this.remoteService) {
        const remoteService = this.remoteService
        this.syncRequested = false
        this.lastError = null
        try {
          await this.syncOnce(remoteService)
        } catch (err) {
          if (!this.syncRequested && this.remoteService === remoteService)
            throw err
        }
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err : new Error(String(err))
      throw err
    } finally {
      this.syncRequested = false
      this.syncPromise = null
      this.updateStatus(
        this.lastError ? 'error' : this.remoteService ? 'idle' : 'offline',
      )
    }
  }

  private async syncOnce(remoteService: RemoteTaskService): Promise<void> {
    // Fetch all remote tasks
    const remoteTasks = await remoteService.fetchTasks()
    if (this.remoteService !== remoteService) return
    const remoteTaskMap = new Map(remoteTasks.map(t => [t.url!, t]))

    // Get all local tasks
    const container = remoteService.getTaskContainerUrl()
    const localTasks = (await this.localStore.getAllTasks()).filter(
      task => task.url.startsWith('temp:') || task.url.startsWith(container),
    )
    const localTaskMap = new Map(localTasks.map(t => [t.url, t]))

    const createdUrls = new Set<string>()
    let writeError: unknown

    // PHASE 1a: Push pending deletions to remote, then clean up tombstones
    for (const localTask of localTasks) {
      if (this.remoteService !== remoteService) return
      if (localTask.syncStatus !== 'deleted') continue
      if (!localTask.url.startsWith('temp:')) {
        try {
          await remoteService.deleteTask(localTask.url)
        } catch (err) {
          if (isSolidFetchError(err)) throw err
          writeError ??= err
          continue
        }
      }
      await this.localStore.deleteTask(localTask.url, localTask)
    }

    // PHASE 1b: Process active local tasks (push to remote)
    for (const localTask of localTasks) {
      if (this.remoteService !== remoteService) return
      if (localTask.syncStatus === 'deleted') continue
      try {
        const remoteTask = remoteTaskMap.get(localTask.url)

        if (localTask.url.startsWith('temp:')) {
          createdUrls.add(await this.createRemoteTask(localTask, remoteService))
        } else if (remoteTask) {
          if (localTask.syncStatus === 'pending') {
            await this.mergeAndUpdate(localTask, remoteTask)
          }
        } else if (
          localTask.syncStatus !== 'synced' &&
          this.conflictResolution === 'local-wins'
        ) {
          createdUrls.add(await this.createRemoteTask(localTask, remoteService))
        } else {
          await this.localStore.deleteTask(localTask.url, localTask)
        }
      } catch (err) {
        if (isSolidFetchError(err)) throw err
        writeError ??= err
      }
    }

    // PHASE 2: Process remote tasks (pull to local)
    for (const remoteTask of remoteTasks) {
      if (this.remoteService !== remoteService) return
      if (createdUrls.has(remoteTask.url!)) continue

      const localTask = localTaskMap.get(remoteTask.url!)

      if (!localTask) {
        // New remote task: add to local
        await this.syncRemoteToLocal(remoteTask)
      } else if (localTask.syncStatus === 'synced') {
        // Both synced: check if remote is newer
        const localTime = new Date(localTask.lastModified).getTime()
        const remoteTime =
          remoteTask.updatedAt?.getTime() ||
          remoteTask.createdAt?.getTime() ||
          0

        if (remoteTime > localTime) {
          // Remote is newer: update local
          await this.syncRemoteToLocal(remoteTask, localTask)
        }
      }
      // If localTask.syncStatus === 'pending', we already handled it in phase 1
    }

    if (this.remoteService === remoteService) {
      if (writeError) throw writeError
      await this.localStore.setLastSyncTime(new Date())
    }
  }

  /**
   * Create a new task in remote storage
   */
  private async createRemoteTask(
    localTask: StoredTask,
    remoteService: RemoteTaskService,
  ): Promise<string> {
    const newTask = remoteService.createTask?.() ?? new Task()
    newTask.title = localTask.title
    newTask.description = localTask.description
    newTask.priority = localTask.priority
    newTask.dateCreated = localTask.dateCreated
      ? new Date(localTask.dateCreated)
      : undefined
    newTask.startDate = localTask.startDate
      ? new Date(localTask.startDate)
      : undefined
    newTask.endDate = localTask.endDate
      ? new Date(localTask.endDate)
      : undefined
    newTask.status = localTask.status
    newTask.subTaskUrls = localTask.subTaskUrls
    newTask.parentTaskUrl = localTask.parentTaskUrl

    await newTask.save(remoteService.getTaskContainerUrl())
    const url = newTask.url!
    // Redirect saves from the UI while it still holds the previous URL.
    const previousTarget = this.remappedUrls.get(url)
    if (localTask.url !== url) {
      this.remappedUrls.delete(url)
      this.remappedUrls.set(localTask.url, url)
    }
    try {
      if (await this.localStore.remapTask(localTask, url))
        this.syncRequested = true
    } catch (err) {
      if (localTask.url !== url) {
        this.remappedUrls.delete(localTask.url)
        if (previousTarget) this.remappedUrls.set(url, previousTarget)
      }
      throw err
    }
    return url
  }

  /**
   * Merge local and remote task, then update appropriately.
   * Strategy is controlled by this.conflictResolution:
   * - 'local-wins': always push local to remote
   * - 'remote-wins': always pull remote to local
   * - 'last-write-wins': compare timestamps and apply the newer version
   */
  private async mergeAndUpdate(
    localTask: StoredTask,
    remoteTask: Task,
  ): Promise<void> {
    const pushLocalToRemote = async () => {
      remoteTask.title = localTask.title
      remoteTask.description = localTask.description
      remoteTask.priority = localTask.priority
      remoteTask.startDate = localTask.startDate
        ? new Date(localTask.startDate)
        : undefined
      remoteTask.endDate = localTask.endDate
        ? new Date(localTask.endDate)
        : undefined
      remoteTask.status = localTask.status
      remoteTask.subTaskUrls = localTask.subTaskUrls
      remoteTask.parentTaskUrl = localTask.parentTaskUrl
      await remoteTask.save()
      await this.localStore.markAsSynced(localTask)
    }

    if (this.conflictResolution === 'local-wins') {
      await pushLocalToRemote()
    } else if (this.conflictResolution === 'remote-wins') {
      await this.syncRemoteToLocal(remoteTask, localTask)
    } else {
      // last-write-wins: compare timestamps
      const localTime = new Date(localTask.lastModified).getTime()
      const remoteTime =
        remoteTask.updatedAt?.getTime() || remoteTask.createdAt?.getTime() || 0
      if (localTime > remoteTime) {
        await pushLocalToRemote()
      } else {
        await this.syncRemoteToLocal(remoteTask, localTask)
      }
    }
  }

  /**
   * Sync remote task to local storage
   * Used for both adding new tasks and updating existing ones
   */
  private async syncRemoteToLocal(
    remoteTask: Task,
    expected?: StoredTask,
  ): Promise<void> {
    const {
      url,
      title,
      description,
      priority,
      dateCreated,
      startDate,
      endDate,
      status,
      subTaskUrls,
      parentTaskUrl,
    } = remoteTask
    await this.localStore.saveTask(
      {
        url: url!,
        title,
        description,
        priority,
        dateCreated,
        startDate,
        endDate,
        status,
        subTaskUrls,
        parentTaskUrl,
      },
      { expected },
    )
  }

  /**
   * Start automatic syncing at regular intervals
   */
  startAutoSync(intervalMs: number = 60000): void {
    this.stopAutoSync()
    this.syncInterval = window.setInterval(() => {
      this.sync().catch(err => {
        console.error('Auto-sync failed:', err)
      })
    }, intervalMs)
  }

  isAutoSyncRunning(): boolean {
    return this.syncInterval !== null
  }

  /**
   * Stop automatic syncing
   */
  stopAutoSync(): void {
    if (this.syncInterval) {
      clearInterval(this.syncInterval)
      this.syncInterval = null
    }
  }

  /**
   * Extract ID from task URL
   */
  private extractIdFromUrl(url: string): string {
    if (url.startsWith('temp:')) {
      return url.substring(5)
    }
    if (url.includes('#')) {
      return url.split('#')[0].split('/').pop()! + '#' + url.split('#')[1]
    }
    return url.split('/').pop()!
  }

  private resolveTaskUrl(url: string): string {
    let next = this.remappedUrls.get(url)
    while (next && next !== url) {
      url = next
      next = this.remappedUrls.get(url)
    }
    return url
  }

  /**
   * Delete a task.
   * For temp: tasks (never synced), deletes immediately.
   * For synced tasks, persists a tombstone for the next sync to flush.
   */
  async deleteTask(taskUrl: string): Promise<void> {
    taskUrl = this.resolveTaskUrl(taskUrl)
    if (taskUrl.startsWith('temp:')) {
      // Never reached remote; safe to delete immediately
      await this.localStore.deleteTask(taskUrl)
      return
    }

    await this.localStore.markAsDeleted(taskUrl)
  }

  async deleteSubtree(urls: string[], parent?: TaskClass): Promise<void> {
    await this.localStore.deleteSubtree(
      urls.map(url => this.resolveTaskUrl(url)),
      parent && this.toLocalTask(parent),
    )
  }
}

/**
 * Singleton instance
 */
let syncServiceInstance: SyncService | null = null

/**
 * Get or create sync service instance
 */
export function getSyncService(
  localStore: IndexedDBTaskStorage,
  remoteService: RemoteTaskService | SolidTaskService | null = null,
  conflictResolution: ConflictResolution = 'local-wins',
): SyncService {
  if (!syncServiceInstance) {
    syncServiceInstance = new SyncService(
      localStore,
      remoteService,
      conflictResolution,
    )
  }
  return syncServiceInstance
}
