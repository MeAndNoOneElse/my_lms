import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { getToken } from '../services/tokenStorage'

const BASE = '/api/auth/telegram'
const buttonClass = 'rounded-md border border-blue-200 px-3 py-2 text-sm text-blue-700 hover:bg-blue-50 disabled:opacity-50'

async function request(path, { signal, method = 'GET', body, authenticated = false } = {}) {
  const headers = {}
  if (authenticated) {
    const token = getToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }
  if (body) headers['Content-Type'] = 'application/json'

  const response = await fetch(`${BASE}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal,
  })
  if (response.status === 204) return null
  const data = await response.json()
  if (!response.ok) {
    const error = new Error(typeof data.detail === 'string' ? data.detail : 'Не удалось выполнить запрос.')
    error.status = response.status
    throw error
  }
  return data
}

const terminalMessages = {
  expired: 'Срок действия кода истёк. Запросите новый QR-код.',
  rejected: 'Запрос отклонён. Запросите новый QR-код.',
  used: 'Этот QR-код уже использован. Запросите новый.',
  unavailable: 'Запрос недоступен. Запросите новый QR-код.',
}

export function TelegramLogin({ mode = 'login', onLogin, onLinkChange }) {
  const linking = mode === 'link'
  const path = linking ? '/link' : '/login'
  const [config, setConfig] = useState(null)
  const [challenge, setChallenge] = useState(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const actionRequest = useRef(null)
  const pollRequest = useRef(null)
  const loginCallback = useRef(onLogin)

  useEffect(() => {
    loginCallback.current = onLogin
  }, [onLogin])

  useEffect(() => {
    const controller = new AbortController()
    request(linking ? '/link' : '/config', { signal: controller.signal, authenticated: linking })
      .then(setConfig)
      .catch(() => {
        if (!controller.signal.aborted && linking) {
          setError('Не удалось проверить привязку Telegram.')
        }
      })
    return () => {
      controller.abort()
      actionRequest.current?.abort()
    }
  }, [linking])

  useEffect(() => {
    if (!challenge) return
    const controller = new AbortController()
    pollRequest.current = controller
    let timer

    function finish(message) {
      setChallenge(null)
      setStatus('')
      setError(message)
    }

    function schedule() {
      const remaining = challenge.deadline - performance.now()
      timer = setTimeout(poll, Math.max(0, Math.min(1400, remaining)))
    }

    async function poll() {
      if (performance.now() >= challenge.deadline) {
        finish(terminalMessages.expired)
        return
      }
      try {
        const data = await request(`${path}/poll`, {
          signal: controller.signal, method: 'POST', authenticated: linking,
          body: { challenge: challenge.challenge, browser_secret: challenge.browser_secret },
        })
        if (controller.signal.aborted) return
        if (linking && data.state === 'linked') {
          finish('')
          setConfig((value) => ({ ...value, linked: true }))
          onLinkChange?.()
          return
        }
        if (!linking && data.state === 'authenticated') {
          finish('')
          loginCallback.current?.(data.access_token)
          return
        }
        if (data.state === 'pending' || data.state === 'started') {
          setStatus(data.state === 'started' ? 'Ожидаем код в Telegram…' : 'Ожидаем открытие бота…')
          schedule()
          return
        }
        finish(terminalMessages[data.state] || terminalMessages.unavailable)
      } catch (err) {
        if (controller.signal.aborted) return
        if (err.status === 401 || err.status === 503) {
          finish(err.message)
          return
        }
        setStatus('Связь с LMS прервалась. Повторяем проверку…')
        schedule()
      }
    }

    const expiry = setTimeout(() => {
      controller.abort()
      clearTimeout(timer)
      finish(terminalMessages.expired)
    }, Math.max(0, challenge.deadline - performance.now()))
    schedule()
    return () => {
      controller.abort()
      pollRequest.current = null
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [challenge, linking, path, onLinkChange])

  function closeChallenge() {
    pollRequest.current?.abort()
    setChallenge(null)
    setStatus('')
  }

  async function start() {
    if (actionRequest.current) return
    const controller = new AbortController()
    actionRequest.current = controller
    setBusy(true)
    setError('')
    try {
      const data = await request(`${path}/start`, {
        signal: controller.signal, method: 'POST', authenticated: linking,
      })
      const deadline = performance.now() + data.expires_in * 1000
      const qr = await QRCode.toDataURL(data.deep_link, { width: 224, margin: 4 }).catch(() => null)
      if (controller.signal.aborted) return
      setStatus('Ожидаем открытие бота…')
      setChallenge({ ...data, deadline, qr })
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message)
    } finally {
      actionRequest.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function revoke() {
    if (actionRequest.current) return
    const controller = new AbortController()
    actionRequest.current = controller
    setBusy(true)
    setError('')
    try {
      await request('/link', { signal: controller.signal, method: 'DELETE', authenticated: true })
      if (!controller.signal.aborted) {
        setConfig((value) => ({ ...value, linked: false }))
        onLinkChange?.()
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message)
    } finally {
      actionRequest.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (!linking && !config?.enabled) return null

  return (
    <section aria-label="Вход через Telegram" className="mt-4 space-y-3 rounded-md border border-gray-200 p-3">
      {linking && (
        <p className="text-sm text-gray-700">
          {config?.linked ? 'Telegram привязан к вашему аккаунту.' : 'Привязка Telegram для входа по QR-коду.'}
        </p>
      )}
      {config?.linked && (
        <button type="button" className={buttonClass} disabled={busy} onClick={revoke}>Отвязать Telegram</button>
      )}
      {config && !config.enabled && <p className="text-sm text-gray-600">Вход через Telegram недоступен.</p>}
      {config?.enabled && !config.linked && !challenge && (
        <button type="button" className={buttonClass} disabled={busy} onClick={start}>
          {linking ? 'Привязать Telegram' : 'Войти через Telegram'}
        </button>
      )}
      {challenge && (
        <div className="space-y-2 text-sm">
          {challenge.qr && (
            <img src={challenge.qr} alt="QR-код для открытия бота Telegram" width={224} height={224} className="mx-auto" />
          )}
          <a href={challenge.deep_link} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">
            Открыть бота в Telegram
          </a>
          <p>Нажмите «Запустить» в боте и отправьте команду с кодом с этого экрана:</p>
          <p className="text-lg font-semibold"><code>/confirm {challenge.code}</code></p>
          <p className="text-gray-600">
            Подтверждайте только запрос, который вы сами начали. Не пересылайте код.
          </p>
          <p role="status" className="text-gray-600">{status}</p>
          <button type="button" className={buttonClass} onClick={closeChallenge}>Закрыть QR-код</button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </section>
  )
}

export default TelegramLogin
