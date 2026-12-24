import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { startLock } from './lib/lock'
import { App } from './ui/App'
import { flushAll } from './ui/hooks'
import { toast } from './ui/toast'
import './style.css'

startLock()
createRoot(document.getElementById('root')!).render(<App />)

const update = registerSW({
  onNeedRefresh: () => toast('A new version of mySB is ready.', { action: 'Update', run: () => void applyUpdate(), stay: true }),
})

async function applyUpdate() {
  await flushAll()
  const reload = () => location.reload()
  navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true })
  // On the very first visit no worker controls the page yet, so that event never comes.
  setTimeout(reload, 1500)
  void update()
}
