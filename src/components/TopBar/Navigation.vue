<template>
  <nav class="navigation" aria-label="Main navigation">
    <RouterLink
      v-for="item in navigationItems"
      :key="item.name"
      :to="item.path"
      class="nav-link"
    >
      <i :class="item.icon" aria-hidden="true"></i>
      <span>{{ item.name }}</span>
    </RouterLink>
  </nav>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'

interface NavigationItem {
  name: string
  path: string
  icon: string
}

const navigationItems: NavigationItem[] = [
  {
    name: 'Weekly Planner',
    path: '/',
    icon: 'pi pi-calendar',
  },
  {
    name: 'All Tasks',
    path: '/all-tasks',
    icon: 'pi pi-list',
  },
  {
    name: 'About',
    path: '/about',
    icon: 'pi pi-info-circle',
  },
]
</script>

<style scoped>
.navigation {
  display: flex;
  gap: 1rem;
  align-items: center;
}

.nav-link {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  text-decoration: none;
  color: var(--color-text-secondary);
  border-radius: 7px;
  transition: all 0.2s;
}

.nav-link:hover {
  color: var(--color-text-primary);
  background-color: var(--color-surface-alt);
}

.nav-link.router-link-active {
  color: var(--color-text-primary);
  background-color: color-mix(
    in srgb,
    var(--color-accent) 13%,
    var(--color-surface)
  );
}

.nav-link:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

@media (max-width: 768px) {
  .navigation {
    display: grid;
    grid-template-columns: 1.35fr 1fr 0.8fr;
    gap: 0.25rem;
  }

  .nav-link {
    justify-content: center;
    gap: 0.35rem;
    min-height: 44px;
    padding: 0.3rem 0.25rem;
    font-size: 0.8rem;
  }
}
</style>
