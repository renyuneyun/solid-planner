<template>
  <section class="weekly-planner-view">
    <div class="app-container">
      <header class="planner-header">
        <h1 class="view-title">Weekly Planner</h1>
        <p class="week-dates">{{ formatWeekDateRange(0) }}</p>
      </header>
      <form class="quick-capture" @submit.prevent="captureTask">
        <label class="sr-only" for="weekly-task-name">Task title</label>
        <input
          id="weekly-task-name"
          v-model="taskName"
          placeholder="Add a task…"
          :readonly="capturing || Boolean(captureError)"
        />
        <button class="btn-primary" :disabled="capturing || !taskName.trim()">
          {{ captureError ? 'Retry' : 'Add task' }}
        </button>
      </form>
      <p v-if="captureError" role="alert">{{ captureError }}</p>
      <div v-if="undoAction" class="action-feedback">
        <span
          class="feedback-icon pi"
          :class="undoAction.kind === 'complete' ? 'pi-check' : 'pi-clock'"
          aria-hidden="true"
        />
        <span class="feedback-message" role="status">{{
          undoAction.message
        }}</span>
        <button class="undo-action" type="button" @click="undoLastAction">
          Undo
        </button>
      </div>
      <p v-if="actionError" role="alert">{{ actionError }}</p>

      <!-- Focus Now Section -->
      <div class="focus-section">
        <h2 class="section-title">Focus Now</h2>
        <p v-if="!focusNowMergedTasks.length" class="section-description">
          Nothing in focus right now.
        </p>
        <div v-if="focusNowMergedTasks.length > 0" class="task-list">
          <TaskItemWithContext
            v-for="task in focusNowMergedTasks"
            :key="task.id"
            :task="task"
            :show-parent="true"
            :priority="true"
            :focus-reason="true"
            :carryover="isCarryover(task)"
            :completing="pendingCompletions.has(task.id)"
            :can-postpone="true"
            :is-postponed="false"
            @select="openTask"
            @complete="toggleCompletion"
            @postpone="postponeTask"
          />
        </div>
      </div>

      <!-- This Week Section -->
      <div class="week-section">
        <h2 class="section-title">This Week</h2>
        <p v-if="!thisWeekDisplayTasks.length" class="section-description">
          No other tasks this week.
        </p>
        <div v-if="thisWeekDisplayTasks.length > 0" class="task-list">
          <TaskItemWithContext
            v-for="task in thisWeekDisplayTasks"
            :key="task.id"
            :task="task"
            :show-parent="true"
            :priority="false"
            :tasks-in-group="thisWeekMergedTasks"
            :completing="pendingCompletions.has(task.id)"
            :can-postpone="false"
            :carryover="isCarryover(task)"
            @select="openTask"
            @complete="toggleCompletion"
          />
        </div>
      </div>

      <details
        v-if="effectiveCategorized.postponed.length"
        class="postponed-section"
      >
        <summary>
          Postponed ({{ effectiveCategorized.postponed.length }})
        </summary>
        <div class="task-list">
          <TaskItemWithContext
            v-for="task in effectiveCategorized.postponed"
            :key="task.id"
            :task="task"
            show-parent
            is-postponed
            @select="openTask"
            @complete="toggleCompletion"
            @restore="restoreTask"
          />
        </div>
      </details>

      <!-- Upcoming Weeks Section -->
      <details v-if="upcomingWeeksDisplay.length > 0" class="upcoming-section">
        <summary>Upcoming</summary>

        <div
          v-for="weekGroup in upcomingWeeksDisplay"
          :key="weekGroup.week"
          class="week-group"
        >
          <h3 class="week-subtitle">
            {{ getWeekLabel(weekGroup.week) }}
            <span class="week-dates"
              >({{ formatWeekDateRange(weekGroup.week) }})</span
            >
          </h3>
          <div class="task-list">
            <TaskItemWithContext
              v-for="task in weekGroup.displayTasks"
              :key="task.id"
              :task="task"
              :show-parent="true"
              :priority="false"
              :tasks-in-group="weekGroup.tasks"
              @select="openTask"
              @complete="toggleCompletion"
            />
          </div>
        </div>
      </details>
    </div>

    <!-- Task Edit Drawer -->
    <div
      class="detail-overlay"
      :class="{ visible: isDrawerOpen }"
      @click="closeDrawer"
    ></div>

    <div class="task-drawer" :class="{ visible: isDrawerOpen }">
      <div class="drawer-header">
        <h2>Task Details</h2>
        <Button
          icon="pi pi-times"
          text
          title="Close"
          @click="closeDrawer"
          class="close-btn"
        />
      </div>

      <div v-if="selectedTask">
        <TaskForm
          v-model="selectedTask"
          :showSubtasks="true"
          :availableTasksForSubtask="availableTasksForSubtask"
          @remove-subtask="removeSubtask"
          @add-subtask="addSubtask"
          class="drawer-form"
        >
          <template #actions>
            <div class="actions">
              <Button
                label="Save"
                icon="pi pi-check"
                title="Save task"
                @click="saveTask"
              />
              <Button
                label="Cancel"
                icon="pi pi-times"
                text
                title="Cancel"
                @click="closeDrawer"
              />
            </div>
          </template>
        </TaskForm>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import { useTaskStore } from '@/stores/tasks'
import {
  calculateSoftDeadline,
  getWeeklyRelevantTasks,
  categorizeTasksByFocus,
  getUpcomingTasksByWeek,
  getWeekLabel,
  getWeekDateRange,
  getTasksToHideInGroup,
} from '@/utils/priority'
import TaskItemWithContext from '@/components/TaskItemWithContext.vue'
import TaskForm from '@/components/TaskForm.vue'
import { TaskClass } from '@/models/TaskClass'
import { useLocalFirstTasks } from '@/composables/useLocalFirstTasks'
import { useSubtaskManagement } from '@/composables/useSubtaskManagement'
import { useStableSnapshot } from '@/composables/useStableSnapshot'
import { usePostponedTasks } from '@/composables/usePostponedTasks'
import { ANIMATIONS } from '@/config/animations'

const store = useTaskStore()
const taskOperations = ref<ReturnType<typeof useLocalFirstTasks> | null>(null)
const selectedTask = ref<TaskClass | null>(null)
const taskName = ref('')
const capturing = ref(false)
const captureError = ref('')
const actionError = ref('')
const undoAction = ref<{
  task: TaskClass
  kind: 'complete' | 'postpone'
  message: string
}>()
let captureDraft: TaskClass | undefined

async function captureTask() {
  const operations = taskOperations.value
  const name = taskName.value.trim()
  if (!name || capturing.value || !operations) return

  capturing.value = true
  captureError.value = ''
  try {
    if (captureDraft) {
      await operations.updateTask(
        store.taskMap.get(captureDraft.id) ?? captureDraft,
      )
    } else {
      captureDraft = new TaskClass({
        id: uuidv4(),
        name,
        addedDate: new Date(),
      })
      await operations.addTask(captureDraft)
    }
    taskName.value = ''
    captureDraft = undefined
  } catch {
    captureError.value =
      'Could not save this task on this device. Retry to save it.'
  } finally {
    capturing.value = false
  }
}

const isDrawerOpen = computed(() => selectedTask.value !== null)

// Use subtask management composable
const { availableTasksForSubtask, addSubtask, removeSubtask } =
  useSubtaskManagement(selectedTask, taskOperations)

onMounted(() => {
  taskOperations.value = useLocalFirstTasks()
})

// Get all tasks and graph
const allTasksArray = computed(
  () => Array.from(store.taskMap.values()) as TaskClass[],
)
const allTasksMap = computed(() => store.taskMap)
const graph = computed(() => store.graph)

// Get weekly relevant tasks
const weeklyTasks = computed(() => {
  return getWeeklyRelevantTasks(allTasksArray.value)
})

// Postpone: session state backed by localStorage, local-only for now
// TODO(sync): see usePostponedTasks.ts for future Solid Pod sync notes
const { postponedIds, postpone, restore } = usePostponedTasks()

const effectiveCategorized = computed(() => {
  const activeWeeklyTasks = weeklyTasks.value.filter(
    t => !postponedIds.value.has(t.id),
  )
  const postponedTasks = weeklyTasks.value.filter(t =>
    postponedIds.value.has(t.id),
  )

  const { focusNow, thisWeek } = categorizeTasksByFocus(
    activeWeeklyTasks,
    graph.value,
    allTasksMap.value,
  )

  return {
    focusNow,
    thisWeek,
    postponed: postponedTasks,
  }
})

// Snapshot of { group, index } for every task — one async tick behind live state.
// Still holds the pre-mutation position when completeTask() runs synchronously
// after toggling completion.
const taskPositionSnapshot = useStableSnapshot(() => {
  const map = new Map<
    string,
    { group: 'focusNow' | 'thisWeek'; index: number }
  >()
  effectiveCategorized.value.focusNow.forEach((t, i) =>
    map.set(t.id, { group: 'focusNow', index: i }),
  )
  effectiveCategorized.value.thisWeek.forEach((t, i) =>
    map.set(t.id, { group: 'thisWeek', index: i }),
  )
  return map
})

// Pending completions: tasks marked complete but still shown briefly for undo.
// Stores the task object and its pre-mutation position so it can be merged back
// into the live display list at the correct location.
const pendingCompletions = ref(
  new Map<
    string,
    {
      task: TaskClass
      group: 'focusNow' | 'thisWeek'
      index: number
      timerId: ReturnType<typeof setTimeout>
    }
  >(),
)

// Merge completing tasks back into a live section list at their original indices.
// Sort descending so earlier splices don't shift later insertion points.
function mergeCompleting(
  live: TaskClass[],
  group: 'focusNow' | 'thisWeek',
): TaskClass[] {
  const entries = Array.from(pendingCompletions.value.values())
    .filter(e => e.group === group)
    .sort((a, b) => b.index - a.index)
  if (entries.length === 0) return live
  const result = [...live]
  for (const e of entries) {
    result.splice(Math.min(e.index, result.length), 0, e.task)
  }
  return result
}

// Merged lists (live + completing tasks re-inserted) before subtask hiding.
// Used as tasksInGroup so TaskItemWithContext can find children to display inline.
const focusNowMergedTasks = computed(() =>
  mergeCompleting(effectiveCategorized.value.focusNow, 'focusNow'),
)
const thisWeekMergedTasks = computed(() =>
  mergeCompleting(effectiveCategorized.value.thisWeek, 'thisWeek'),
)

const thisWeekDisplayTasks = computed(() => {
  const hidden = getTasksToHideInGroup(thisWeekMergedTasks.value, graph.value)
  return thisWeekMergedTasks.value.filter(task => !hidden.has(task.id))
})

// Get upcoming weeks
const upcomingWeeks = computed(() => {
  return getUpcomingTasksByWeek(allTasksArray.value, 4)
})

const upcomingWeeksDisplay = computed(() => {
  return upcomingWeeks.value
    .map(group => {
      const hidden = getTasksToHideInGroup(group.tasks, graph.value)
      return {
        ...group,
        displayTasks: group.tasks.filter(task => !hidden.has(task.id)),
      }
    })
    .filter(group => group.displayTasks.length > 0)
})

function isCarryover(task: TaskClass): boolean {
  const { start, end } = getWeekDateRange(-1)
  const dates = [task.startDate, task.endDate || calculateSoftDeadline(task)]
  return dates.some(date => date && date >= start && date <= end)
}

// Format week date range for display
function formatWeekDateRange(weekNum: number): string {
  const { start, end } = getWeekDateRange(weekNum)
  return (
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
    }).format(start) +
    ' - ' +
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
    }).format(end)
  )
}

function openTask(task: TaskClass) {
  selectedTask.value = task
}

function toggleCompletion(task: TaskClass) {
  task.completed = !task.completed
  return completeTask(task)
}

async function completeTask(task: TaskClass) {
  if (!taskOperations.value) return

  actionError.value = ''
  const isNowComplete = task.completed

  if (isNowComplete) {
    // Clear any postpone state when completing
    restore(task.id)

    const existing = pendingCompletions.value.get(task.id)
    if (existing) clearTimeout(existing.timerId)

    // taskPositionSnapshot is one async tick behind, so it still holds the
    // pre-mutation position at this synchronous point in the call stack.
    const pos = taskPositionSnapshot.value.get(task.id)

    if (pos) {
      const timerId = setTimeout(() => {
        pendingCompletions.value.delete(task.id)
      }, ANIMATIONS.COMPLETION_FADE_DURATION)

      pendingCompletions.value.set(task.id, {
        task,
        group: pos.group,
        index: pos.index,
        timerId,
      })
    }
  } else {
    // User is undoing the completion
    const entry = pendingCompletions.value.get(task.id)
    if (entry) {
      clearTimeout(entry.timerId)
      pendingCompletions.value.delete(task.id)
    }
  }

  if (isNowComplete) {
    undoAction.value = {
      task,
      kind: 'complete',
      message: `Completed: ${task.name}`,
    }
  } else if (
    undoAction.value?.task.id === task.id &&
    undoAction.value.kind === 'complete'
  ) {
    undoAction.value = undefined
  }

  try {
    await taskOperations.value.updateTask(task)
  } catch {
    actionError.value = 'Could not save the completion change on this device.'
  }
}

async function saveTask() {
  if (!selectedTask.value || !taskOperations.value) return
  try {
    await taskOperations.value.updateTask(selectedTask.value)
    closeDrawer()
  } catch (err) {
    console.error('Failed to save task:', err)
  }
}

function postponeTask(task: TaskClass) {
  postpone(task.id)
  undoAction.value = {
    task,
    kind: 'postpone',
    message: `Postponed: ${task.name}`,
  }
}

function restoreTask(task: TaskClass) {
  restore(task.id)
  if (
    undoAction.value?.task.id === task.id &&
    undoAction.value.kind === 'postpone'
  ) {
    undoAction.value = undefined
  }
}

async function undoLastAction() {
  const action = undoAction.value
  if (!action) return
  undoAction.value = undefined
  if (action.kind === 'postpone') {
    restoreTask(action.task)
  } else {
    const task = store.taskMap.get(action.task.id)
    if (task?.completed) await toggleCompletion(task)
  }
}

onUnmounted(() => {
  for (const completion of pendingCompletions.value.values())
    clearTimeout(completion.timerId)
})

function closeDrawer() {
  selectedTask.value = null
}
</script>

<style scoped>
.weekly-planner-view {
  padding: clamp(1.5rem, 4vw, 3rem) 0;
}

.app-container {
  max-width: 760px;
  margin: 0 auto;
  padding: 0 1rem;
}

.planner-header {
  margin-bottom: 1.25rem;
}

.view-title {
  font-size: clamp(1.75rem, 5vw, 2.5rem);
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.035em;
  color: var(--color-text-primary);
}

.quick-capture {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  margin-bottom: 1.75rem;
}

.quick-capture input {
  flex: 1;
  min-width: 0;
  padding: 0.55rem 0.75rem;
  min-height: 44px;
  border-radius: 8px;
  border: 1px solid var(--color-border-light);
  background: var(--color-surface);
  color: var(--color-text-primary);
}

.action-feedback {
  --feedback-accent: var(--p-primary-color, var(--color-accent-dark));
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 0.75rem;
  align-items: center;
  margin: -0.75rem 0 1.5rem;
  padding: 0.5rem 0.65rem 0.5rem 0.75rem;
  background: color-mix(
    in srgb,
    var(--feedback-accent) 6%,
    var(--color-surface)
  );
  border: 1px solid
    color-mix(in srgb, var(--feedback-accent) 23%, var(--color-border-light));
  border-radius: 10px;
  color: var(--color-text-primary);
}

.feedback-icon {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 50%;
  background: color-mix(
    in srgb,
    var(--feedback-accent) 14%,
    var(--color-surface)
  );
  font-size: 0.9rem;
}

.feedback-message {
  font-size: 0.9rem;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.undo-action {
  min-height: 44px;
  padding: 0 0.85rem;
  border: 1px solid var(--color-border-light);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-size: 0.875rem;
  font-weight: 650;
  cursor: pointer;
}

.undo-action:hover {
  border-color: var(--feedback-accent);
  background: var(--color-surface-alt);
}

.quick-capture :focus-visible,
.undo-action:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.focus-section,
.week-section,
.postponed-section,
.upcoming-section {
  margin-bottom: 1.5rem;
}

.focus-section .section-title::before {
  content: '';
  display: inline-block;
  width: 0.55rem;
  height: 0.55rem;
  margin-inline-end: 0.5rem;
  border-radius: 50%;
  background: var(--color-priority-border);
  vertical-align: 0.13em;
}

.postponed-section,
.upcoming-section {
  padding: 0.75rem 0;
  border-top: 1px solid var(--color-border-medium);
}

summary {
  cursor: pointer;
  font-weight: 600;
}

details[open] > summary {
  margin-bottom: 0.75rem;
}

.week-group {
  margin-bottom: 2rem;
  padding-left: 1rem;
  border-left: 3px solid var(--color-border-medium);
}

.week-group:last-child {
  margin-bottom: 0;
}

.week-subtitle {
  font-size: 1.1rem;
  font-weight: 600;
  margin-bottom: 0.75rem;
  color: var(--color-inprogress-accent);
}

.week-dates {
  font-size: 0.85rem;
  font-weight: 400;
  color: var(--color-text-muted);
  margin-inline-start: 0.5rem;
}

.planner-header .week-dates {
  margin: 0.45rem 0 0;
  color: var(--color-text-secondary);
}

.section-title {
  font-size: 1.2rem;
  font-weight: 600;
  margin-bottom: 0.5rem;
  color: var(--color-text-primary);
}

.section-description {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
  margin-bottom: 1rem;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

/* Drawer styles */
.task-drawer {
  position: fixed;
  right: 0;
  top: 0;
  width: 480px;
  height: 100vh;
  background-color: var(--color-surface);
  box-shadow: -5px 0 15px rgba(0, 0, 0, 0.1);
  padding: 1.5rem 2rem;
  overflow-y: auto;
  z-index: 100;
  transition: transform 0.3s ease;
  transform: translateX(100%);
}

.task-drawer.visible {
  transform: translateX(0);
}

.drawer-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1.5rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--color-border-subtle);
}

.drawer-header h2 {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 1.5rem;
}

.close-btn {
  margin-top: -0.5rem;
}

.drawer-form {
  max-width: 100%;
}

.actions {
  display: flex;
  justify-content: space-between;
  margin-top: 2rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--color-border-subtle);
}

.detail-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.3);
  z-index: 99;
  opacity: 0;
  visibility: hidden;
  transition: opacity 0.3s;
}

.detail-overlay.visible {
  opacity: 1;
  visibility: visible;
}

:deep(.p-dropdown),
:deep(.p-calendar),
:deep(.p-inputtext) {
  width: 100%;
}

:deep(.p-calendar .p-inputtext) {
  width: 100%;
}

:deep(.p-inputtextarea) {
  width: 100%;
  min-height: 120px;
}

@media (max-width: 992px) {
  .task-drawer {
    width: 100%;
  }
}

.btn-primary {
  display: inline-block;
  min-height: 44px;
  white-space: nowrap;
  font-weight: 600;
  padding: 0.5rem 1rem;
  background: var(--color-accent);
  color: white;
  text-decoration: none;
  border-radius: 8px;
  transition: background 0.2s;
}

.btn-primary:disabled {
  opacity: 0.6;
}

.btn-primary:hover:not(:disabled) {
  background: var(--color-accent-dark);
}
</style>
