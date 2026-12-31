import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './theme.css'
import './index.css'
import './primitives.css'
import App from './App.tsx'
import { installArgon2BrowserLoader } from './crypto/argon2Loader.ts'
import { queryClient } from './queryClient.ts'

// Tell argon2-browser where Vite emitted its WASM assets before any derivation
// runs (pm-v1 register/unlock, FE-OPB-1).
installArgon2BrowserLoader()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
