import { openDB } from 'idb'
import type { DBSchema, IDBPDatabase, IDBPObjectStore } from 'idb'
import { v4 as uuidv4 } from 'uuid'

/**
 * IndexedDB schema for local task storage
 */
interface TaskDB extends DBSchema {
  tasks: {
    key: string // task URL
    value: {
      url: string
      title: string
      description?: string
      priority?: number
      dateCreated?: string // ISO string
      startDate?: string // ISO string
      endDate?: string // ISO string
      status?: string
      subTaskUrls?: string[]
      parentTaskUrl?: string
      lastModified: string // ISO string for sync
      revision?: string
      syncStatus: 'synced' | 'pending' | 'conflict' | 'deleted'
    }
    indexes: {
      'by-lastModified': string
      'by-syncStatus': string
    }
  }
  metadata: {
    key: string
    value: {
      key: string
      value: string | number | boolean
    }
  }
}

export type StoredTask = TaskDB['tasks']['value']
type TaskInput = Omit<
  StoredTask,
  | 'lastModified'
  | 'revision'
  | 'syncStatus'
  | 'dateCreated'
  | 'startDate'
  | 'endDate'
> & {
  dateCreated?: Date | string
  startDate?: Date | string
  endDate?: Date | string
}

function toStoredTask(
  task: TaskInput,
  syncStatus: StoredTask['syncStatus'],
): StoredTask {
  const iso = (date?: Date | string) =>
    typeof date === 'string' ? date : date?.toISOString()
  return {
    ...task,
    dateCreated: iso(task.dateCreated),
    startDate: iso(task.startDate),
    endDate: iso(task.endDate),
    lastModified: new Date().toISOString(),
    revision: uuidv4(),
    syncStatus,
  }
}

function matchesSnapshot(
  current: StoredTask | undefined,
  expected: StoredTask | undefined,
) {
  return (
    current?.revision === expected?.revision &&
    current?.lastModified === expected?.lastModified &&
    current?.syncStatus === expected?.syncStatus
  )
}

/**
 * Local storage service using IndexedDB for offline-first task management
 */
export class IndexedDBTaskStorage {
  private db: IDBPDatabase<TaskDB> | null = null
  private readonly dbName = 'solid-planner'
  private readonly version = 1

  /**
   * Initialize the IndexedDB database
   */
  async init(): Promise<void> {
    if (this.db) return

    this.db = await openDB<TaskDB>(this.dbName, this.version, {
      upgrade(db) {
        // Create tasks store
        if (!db.objectStoreNames.contains('tasks')) {
          const taskStore = db.createObjectStore('tasks', { keyPath: 'url' })
          taskStore.createIndex('by-lastModified', 'lastModified')
          taskStore.createIndex('by-syncStatus', 'syncStatus')
        }

        // Create metadata store
        if (!db.objectStoreNames.contains('metadata')) {
          db.createObjectStore('metadata', { keyPath: 'key' })
        }
      },
    })
  }

  /**
   * Save task to local storage
   * Accepts dates as either Date objects or ISO strings for flexibility
   */
  async saveTask(
    task: TaskInput,
    sync?: { expected: StoredTask | undefined },
  ): Promise<void> {
    const taskData = toStoredTask(task, sync ? 'synced' : 'pending')
    if (!this.db) await this.init()

    if (sync) {
      await this.applySyncResult(task.url, sync.expected, taskData)
    } else {
      await this.db!.put('tasks', taskData)
    }
  }

  async saveTasks(tasks: TaskInput[]): Promise<void> {
    const records = tasks.map(task => toStoredTask(task, 'pending'))
    if (!this.db) await this.init()

    const transaction = this.db!.transaction('tasks', 'readwrite')
    await Promise.all([
      transaction.done,
      ...records.map(task => transaction.store.put(task)),
    ])
  }

  /**
   * Apply a sync result only if the record still matches the version the sync read.
   */
  private async applySyncResult(
    url: string,
    expected: StoredTask | undefined,
    result?: StoredTask,
  ) {
    const transaction = this.db!.transaction('tasks', 'readwrite')
    const current = await transaction.store.get(url)
    if (matchesSnapshot(current, expected)) {
      if (result) await transaction.store.put(result)
      else await transaction.store.delete(url)
    }
    await transaction.done
  }

  /**
   * Get task from local storage
   */
  async getTask(url: string) {
    if (!this.db) await this.init()
    return await this.db!.get('tasks', url)
  }

  /**
   * Get all tasks from local storage
   */
  async getAllTasks() {
    if (!this.db) await this.init()
    return await this.db!.getAll('tasks')
  }

  /**
   * Get tasks pending sync
   */
  async getPendingTasks() {
    if (!this.db) await this.init()
    const index = this.db!.transaction('tasks').store.index('by-syncStatus')
    return await index.getAll('pending')
  }

  /**
   * Mark task as synced
   */
  async markAsSynced(expected: StoredTask): Promise<void> {
    if (!this.db) await this.init()

    await this.applySyncResult(expected.url, expected, {
      ...expected,
      syncStatus: 'synced',
    })
  }

  async remapTask(expected: StoredTask, url: string): Promise<boolean> {
    if (!this.db) await this.init()

    const transaction = this.db!.transaction('tasks', 'readwrite')
    const current = await transaction.store.get(expected.url)
    const syncStatus = !current
      ? 'deleted'
      : matchesSnapshot(current, expected)
        ? 'synced'
        : current.syncStatus

    await transaction.store.put({ ...(current ?? expected), url, syncStatus })
    if (expected.url !== url) await transaction.store.delete(expected.url)
    await transaction.done
    return syncStatus !== 'synced'
  }

  /**
   * Mark task as deleted (tombstone) for deferred remote deletion during sync
   */
  async markAsDeleted(url: string): Promise<void> {
    if (!this.db) await this.init()
    const transaction = this.db!.transaction('tasks', 'readwrite')
    await Promise.all([
      transaction.done,
      this.writeTombstone(transaction.store, url),
    ])
  }

  private async writeTombstone(
    store: IDBPObjectStore<TaskDB, ['tasks'], 'tasks', 'readwrite'>,
    url: string,
  ) {
    const task = await store.get(url)
    if (task) {
      await store.put({
        ...task,
        syncStatus: 'deleted',
        revision: uuidv4(),
      })
    }
  }

  async deleteSubtree(urls: string[], parent?: TaskInput): Promise<void> {
    const parentTask = parent && toStoredTask(parent, 'pending')
    if (!this.db) await this.init()
    const transaction = this.db!.transaction('tasks', 'readwrite')
    const writes = urls.map(url =>
      url.startsWith('temp:')
        ? transaction.store.delete(url)
        : this.writeTombstone(transaction.store, url),
    )
    await Promise.all([
      transaction.done,
      parentTask && transaction.store.put(parentTask),
      ...writes,
    ])
  }

  /**
   * Mark task as conflict
   */
  async markAsConflict(url: string): Promise<void> {
    if (!this.db) await this.init()

    const task = await this.db!.get('tasks', url)
    if (task) {
      task.syncStatus = 'conflict'
      await this.db!.put('tasks', task)
    }
  }

  /**
   * Delete task from local storage
   */
  async deleteTask(url: string, expected?: StoredTask): Promise<void> {
    if (!this.db) await this.init()
    if (expected) {
      await this.applySyncResult(url, expected)
    } else {
      await this.db!.delete('tasks', url)
    }
  }

  /**
   * Clear all tasks (for testing or reset)
   */
  async clearAllTasks(): Promise<void> {
    if (!this.db) await this.init()
    await this.db!.clear('tasks')
  }

  /**
   * Get metadata value
   */
  async getMetadata(
    key: string,
  ): Promise<string | number | boolean | undefined> {
    if (!this.db) await this.init()
    const result = await this.db!.get('metadata', key)
    return result?.value
  }

  /**
   * Set metadata value
   */
  async setMetadata(
    key: string,
    value: string | number | boolean,
  ): Promise<void> {
    if (!this.db) await this.init()
    await this.db!.put('metadata', { key, value })
  }

  /**
   * Get last sync timestamp
   */
  async getLastSyncTime(): Promise<Date | null> {
    const timestamp = await this.getMetadata('lastSyncTime')
    return timestamp ? new Date(timestamp as string) : null
  }

  /**
   * Set last sync timestamp
   */
  async setLastSyncTime(date: Date): Promise<void> {
    await this.setMetadata('lastSyncTime', date.toISOString())
  }
}

/**
 * Create a singleton instance of IndexedDB storage
 */
let instance: IndexedDBTaskStorage | null = null

export function getIndexedDBStorage(): IndexedDBTaskStorage {
  if (!instance) {
    instance = new IndexedDBTaskStorage()
  }
  return instance
}
