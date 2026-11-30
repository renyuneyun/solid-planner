<template>
  <div class="brand">
    <RouterLink to="/" class="brand-link" aria-label="Solid Planner home">
      <i class="pi pi-calendar" aria-hidden="true"></i>
      <span class="brand-text">Solid Planner</span>
    </RouterLink>
  </div>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
</script>

<style scoped>
.brand {
  display: flex;
  align-items: center;
}

.brand-link {
  display: flex;
  align-items: center;
  text-decoration: none;
  gap: 0.5rem;
  color: var(--color-text-primary);
  font-weight: 600;
  font-size: 1.25rem;
  transition: color 0.2s;
}

.brand-link:hover {
  color: var(--color-accent);
}

.brand-link i {
  font-size: 1.25rem;
}

.brand-text {
  font-size: 1.05rem;
  font-weight: 600;
}

@media (max-width: 380px) {
  .brand-text {
    display: none;
  }
}
</style>
