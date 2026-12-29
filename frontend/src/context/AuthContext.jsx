import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { getToken, setToken, clearToken } from '../services/tokenStorage'
import { forgetKnowledgeDraft } from '../services/knowledgeDraft'

const AuthContext = createContext(null)

function usernameFromToken(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]))
    return payload.sub
  } catch (e) {
    return null
  }
}

async function fetchMe(token) {
  try {
    const res = await fetch('/api/users/me', {
      headers: { Authorization: 'Bearer ' + token },
    })
    if (res.ok) return await res.json()
  } catch (e) {
    console.error('Не удалось загрузить профиль пользователя:', e)
  }
  return null
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  const refreshUser = useCallback(async () => {
    const token = getToken()
    if (!token) {
      setUser(null)
      return null
    }
    const me = await fetchMe(token)
    if (me) {
      setUser(me)
      return me
    }
    const username = usernameFromToken(token)
    const fallback = username ? { username } : null
    setUser(fallback)
    return fallback
  }, [])

  useEffect(() => {
    const token = getToken()
    if (token) {
      refreshUser().finally(() => setLoading(false))
    } else {
      setLoading(false)
    }
  }, [refreshUser])

  const login = (token) => {
    forgetKnowledgeDraft()
    setToken(token)
    const username = usernameFromToken(token)
    if (username) setUser({ username })
    fetchMe(token).then((me) => {
      if (me) setUser(me)
    })
  }

  const logout = () => {
    forgetKnowledgeDraft()
    clearToken()
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, login, logout, loading, refreshUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
