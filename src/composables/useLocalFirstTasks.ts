import { ref, computed, watch, onScopeDispose } from 'vue'
import { useTaskStore } from '@/stores/tasks'
import { TaskClass } from '@/models/TaskClass'
import { useIndexedDBStorage } from './useIndexedDBStorage'
import { useSolidStorage } from './useSolidStorage'
import { getIndexedDBStorage } from '@/storage/local/indexeddb-storage'
import { getSyncService } from '@/storage/sync/sync-service'
import type { SyncStatus } from '@/storage/sync/sync-service'

const AUTO_SYNC_INTERVAL = 1000 * 60 * 10 // 10 minutes

const storeActivity = new WeakMap<
  ReturnType<typeof useTaskStore>,
  { mutation: number; load: number; writes: Set<Promise<void>> }
>()

/**
 * Composable for managing tasks with local-first architecture
 * Orchestrates between IndexedDB local storage and Solid Pod remote storage
 * Provides automatic syncing when authenticated, offline support when not
 */
export function useLocalFirstTasks() {
  const taskStore = useTaskStore()

  const isLoading = ref(false)
  const error = ref<string | null>(null)

  // Track if this is initial load vs logout
  const isInitialLoad = ref(true)

  // Initialize storage services
  const localStorage = useIndexedDBStorage()
  const solidStorage = useSolidStorage()

  // Create sync service (using raw IndexedDB storage for sync internals)
  const localStore = getIndexedDBStorage()
  const syncService = getSyncService(localStore)
  const syncStatus = ref<SyncStatus>(syncService.getStatus())

  const isAuthenticated = computed(() => solidStorage.isAuthenticated.value)
  const isOnline = computed(() => syncStatus.value !== 'offline')

  const activity = storeActivity.get(taskStore) ?? {
    mutation: 0,
    load: 0,
    writes: new Set<Promise<void>>(),
  }
  storeActivity.set(taskStore, activity)

  async function trackWrite(write: Promise<void>) {
    activity.mutation++
    activity.writes.add(write)
    try {
      await write
    } finally {
      activity.writes.delete(write)
    }
  }

  async function refreshTasks() {
    const load = ++activity.load
    while (load === activity.load) {
      if (activity.writes.size) {
        await Promise.allSettled(activity.writes)
        continue
      }
      const mutation = activity.mutation
      const tasks = await syncService.loadLocal()
      if (load !== activity.load) return
      if (mutation !== activity.mutation) continue

      const { graph } = taskStore.convertTasksToGraph(tasks)
      taskStore.loadTaskClasses(tasks, graph)
      return
    }
  }

  // A failed pass can still have committed updates for other tasks.
  const unsubscribeStatusChange = syncService.onStatusChange(async status => {
    syncStatus.value = status
    if (
      (status === 'idle' || status === 'error') &&
      solidStorage.getService()
    ) {
      try {
        await refreshTasks()
      } catch (err) {
        console.error('Failed to reload tasks after sync:', err)
      }
    }
  })
  onScopeDispose(unsubscribeStatusChange)

  // Watch for Solid service initialization and update sync service
  watch(
    () => solidStorage.getService(),
    async newService => {
      syncService.setRemoteService(newService)
      if (newService) {
        // Only trigger initial sync and start auto-sync when the service becomes
        // newly available (i.e. the user just logged in). If auto-sync is already
        // running it means another composable instance already bootstrapped it, so
        // we skip the redundant sync that would otherwise fire on every view mount.
        if (!syncService.isAutoSyncRunning()) {
          syncService.startAutoSync(AUTO_SYNC_INTERVAL)
          await syncService.sync().catch(err => {
            console.error('Initial sync after login failed:', err)
          })
        }
      } else {
        syncService.stopAutoSync()
      }
    },
    { immediate: true },
  )

  /**
   * Load tasks from local storage.
   * Syncing is handled separately by the service watcher and auto-sync;
   * the onStatusChange callback reloads the store after each sync completes.
   */
  async function loadTasks() {
    isLoading.value = true
    error.value = null

    try {
      await refreshTasks()
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to load tasks'
      console.error('Failed to load tasks:', err)
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Save all tasks (local-first, then sync)
   */
  async function saveTasks() {
    isLoading.value = true
    error.value = null

    try {
      // Save to local storage first (instant)
      const allTasks = Array.from(taskStore.taskMap.values())
      await trackWrite(syncService.saveLocalTasks(allTasks))

      // Then sync to remote in background
      if (solidStorage.getService()) {
        syncService.sync().catch(err => {
          console.error('Background sync failed:', err)
          error.value = err instanceof Error ? err.message : 'Sync failed'
        })
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to save tasks'
      console.error('Failed to save tasks:', err)
      throw err
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Add a new TaskClass (local-first, then sync)
   */
  async function addTask(taskClass: TaskClass) {
    // Optimistic update: show in UI immediately
    taskStore.addTaskClass(taskClass)

    try {
      await trackWrite(syncService.saveLocal(taskClass))

      // Sync to remote in background
      if (solidStorage.getService()) {
        syncService.sync().catch(err => {
          console.error('Background sync failed:', err)
        })
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to save task'
      console.error('Failed to save task:', err)
      throw err
    }
  }

  /**
   * Update a TaskClass (local-first, then sync)
   */
  async function updateTask(taskClass: TaskClass) {
    // Optimistic update: show in UI immediately
    taskStore.updateTaskClass(taskClass)

    try {
      await trackWrite(syncService.saveLocal(taskClass))

      // Then sync to remote in background
      if (solidStorage.getService()) {
        syncService.sync().catch(err => {
          console.error('Background sync failed:', err)
        })
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to update task'
      console.error('Failed to update task:', err)
      throw err
    }
  }

  /**
   * Remove a TaskClass (local-first, then sync)
   */
  async function removeTask(taskOrId: TaskClass | string) {
    const taskId = typeof taskOrId === 'string' ? taskOrId : taskOrId.id
    const task =
      typeof taskOrId === 'string' ? taskStore.taskMap.get(taskOrId) : taskOrId

    if (!task) {
      error.value = `Task ${taskId} not found`
      return
    }

    const urls = taskStore.graph.getAllDescendantIds(taskId).map(id => {
      const entry = id === taskId ? task : taskStore.taskMap.get(id)
      return entry?.fullId || `temp:${id}`
    })
    const parent = task.parentId
      ? taskStore.taskMap.get(task.parentId)
      : undefined
    taskStore.removeTaskClass(taskId)

    try {
      await trackWrite(
        urls.length > 1 || parent
          ? syncService.deleteSubtree(urls, parent)
          : syncService.deleteTask(urls[0]),
      )
      if (solidStorage.getService()) {
        syncService.sync().catch(err => {
          console.error('Background sync failed:', err)
        })
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to delete task'
      console.error('Failed to delete task:', err)
      throw err
    }
  }

  /**
   * Manually trigger a sync operation
   */
  async function manualSync() {
    return syncService.sync()
  }

  // Initialize on first use
  watch(
    isAuthenticated,
    async newAuth => {
      if (newAuth) {
        // User logged in - load tasks with sync
        await loadTasks()
        isInitialLoad.value = false
      } else if (isInitialLoad.value) {
        // Initial load without auth - load from local only
        await loadTasks()
        isInitialLoad.value = false
      }
      // Note: We don't clear tasks on logout - this is a local-first app
      // Local tasks remain accessible, only remote sync stops
    },
    { immediate: true },
  )

  return {
    // State
    isLoading,
    error,
    isAuthenticated,
    isOnline,
    syncStatus,

    // Methods
    loadTasks,
    saveTasks,
    addTask,
    updateTask,
    removeTask,
    manualSync,

    // Storage composables (for advanced use)
    localStorage,
    solidStorage,
  }
}
