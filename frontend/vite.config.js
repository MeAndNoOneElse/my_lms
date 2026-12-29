import { createLogger, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const logger = createLogger()
const logError = logger.error.bind(logger)
logger.error = (message, options) => {
  if (/http proxy error:[^\n]*\/(?:api\/)?google\/callback(?:[?\s]|$)/.test(message)) {
    return logError('Google OAuth callback: ошибка перенаправления на API.', { timestamp: true })
  }
  return logError(message, options)
}

export default defineConfig({
  customLogger: logger,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.LMS_API_TARGET || 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
