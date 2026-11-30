import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { useSessionStore } from 'solid-helper-vue'
import PrimeVue from 'primevue/config'
import Aura from '@primevue/themes/aura'
import DialogService from 'primevue/dialogservice'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'
import Tooltip from 'primevue/tooltip'
import 'primeicons/primeicons.css'

import App from './App.vue'
import { createAppRouter } from './router'
import {
  initializeSolidSession,
  isSolidCallback,
} from './solid/session-navigation'

const app = createApp(App)

const pinia = createPinia()
app.use(pinia)

app.use(PrimeVue, {
  theme: {
    preset: Aura,
  },
})
app.use(DialogService)
app.use(ToastService)
app.use(ConfirmationService)
app.directive('tooltip', Tooltip)

async function startApp() {
  const url = new URL(window.location.href)
  const sessionReady = initializeSolidSession(
    useSessionStore(pinia),
    url,
  ).catch(error => {
    console.error('Failed to initialize Solid session:', error)
  })
  if (isSolidCallback(url)) {
    await sessionReady
  }

  app.use(createAppRouter())
  app.mount('#app')
}

void startApp()
