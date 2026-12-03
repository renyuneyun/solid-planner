import { ref, shallowRef, computed, watch, type ShallowRef } from 'vue'
import { useSessionStore } from 'solid-helper-vue'
import {
  createSolidTaskService,
  type SolidTaskService,
} from '@/storage/soukai/soukai-storage'
import type { TaskClass } from '@/models/TaskClass'
import { findStorage } from '@renyuneyun/solid-helper'

const sessionServices = new WeakMap<
  ReturnType<typeof useSessionStore>,
  {
    service: ShallowRef<SolidTaskService | null>
    webId?: string
    fetch?: typeof fetch
    lookup?: Promise<void>
  }
>()

/**
 * Composable for managing tasks with Solid Pod storage
 * Handles authentication and remote storage operations
 */
export function useSolidStorage() {
  const sessionStore = useSessionStore()

  const isLoading = ref(false)
  const error = ref<string | null>(null)
  const storage = sessionServices.get(sessionStore) ?? {
    service: shallowRef<SolidTaskService | null>(null),
  }
  sessionServices.set(sessionStore, storage)
  const solidService = storage.service

  const isAuthenticated = computed(() => !!sessionStore.webid)
  const hasService = computed(() => !!solidService.value)

  /**
   * Initialize the Solid service when user logs in
   */
  async function initializeService() {
    const webId = sessionStore.webid || undefined
    const authFetch = sessionStore.session?.fetch
    if (storage.webId !== webId || storage.fetch !== authFetch) {
      storage.webId = webId
      storage.fetch = authFetch
      storage.lookup = undefined
      solidService.value = null
    }
    if (!webId || !authFetch || solidService.value) return

    const lookup = (storage.lookup ??= findStorage(webId).then(storageUrl => {
      // Check live credentials as well as the lookup identity before using the result.
      if (
        storage.lookup !== lookup ||
        sessionStore.webid !== webId ||
        sessionStore.session?.fetch !== authFetch
      )
        return
      if (!storageUrl) throw new Error('Could not find storage for WebID')
      const service: SolidTaskService = createSolidTaskService(
        storageUrl,
        authFetch,
        (): boolean =>
          solidService.value === service &&
          sessionStore.webid === webId &&
          sessionStore.session?.fetch === authFetch,
      )
      solidService.value = service
    }))

    try {
      await lookup
    } catch (err) {
      if (storage.lookup !== lookup) return
      error.value =
        err instanceof Error ? err.message : 'Failed to initialize service'
      console.error('Failed to initialize Solid service:', err)
      throw err
    } finally {
      if (storage.lookup === lookup) storage.lookup = undefined
    }
  }

  /**
   * Load all tasks from Solid Pod
   */
  async function loadRemote(): Promise<TaskClass[]> {
    if (!solidService.value) {
      throw new Error('Solid service not initialized')
    }

    isLoading.value = true
    error.value = null

    try {
      const { taskClasses } = await solidService.value.loadTasksAsTaskClasses()
      return taskClasses
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : 'Failed to load remote tasks'
      console.error('Failed to load from Solid Pod:', err)
      throw err
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Save a task to Solid Pod
   */
  async function saveRemote(task: TaskClass): Promise<void> {
    if (!solidService.value) {
      throw new Error('Solid service not initialized')
    }

    error.value = null

    try {
      await solidService.value.saveTaskClass(task)
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : 'Failed to save remote task'
      console.error('Failed to save to Solid Pod:', err)
      throw err
    }
  }

  /**
   * Save multiple tasks to Solid Pod
   */
  async function saveRemoteBatch(tasks: TaskClass[]): Promise<void> {
    if (!solidService.value) {
      throw new Error('Solid service not initialized')
    }

    error.value = null

    try {
      await solidService.value.saveTaskClasses(tasks)
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : 'Failed to save remote tasks'
      console.error('Failed to save batch to Solid Pod:', err)
      throw err
    }
  }

  /**
   * Delete a task from Solid Pod
   */
  async function deleteRemote(taskId: string): Promise<void> {
    if (!solidService.value) {
      throw new Error('Solid service not initialized')
    }

    error.value = null

    try {
      await solidService.value.deleteTask(taskId)
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : 'Failed to delete remote task'
      console.error('Failed to delete from Solid Pod:', err)
      throw err
    }
  }

  /**
   * Get the Solid service instance
   * Used by sync service for direct access
   */
  function getService() {
    return solidService.value
  }

  // Watch for authentication changes and initialize service
  watch(
    [() => sessionStore.webid, () => sessionStore.session?.fetch],
    () => {
      initializeService().catch(() => {})
    },
    { immediate: true, flush: 'sync' },
  )

  return {
    // State
    isLoading,
    error,
    isAuthenticated,
    hasService,

    // Methods
    initializeService,
    loadRemote,
    saveRemote,
    saveRemoteBatch,
    deleteRemote,
    getService,
  }
}
