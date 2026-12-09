import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AppProvider } from './data/store'
import './styles/global.css'
// 响应式 / 可访问性 / 输入适配层，必须排在 global.css 之后
import './styles/adaptive.css'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </React.StrictMode>,
)
