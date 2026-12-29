import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import { User, Lock, ArrowRight } from 'lucide-react'
import { TelegramLogin } from '../components/TelegramLogin'
import { GoogleSignIn } from '../components/GoogleConnect'

export default function Login() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const { login } = useAuth()
  const navigate = useNavigate()

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    try {
      const res = await API.post('/auth/token', { username, password })
      login(res.data.access_token)
      navigate('/')
    } catch (err) {
      setError('Неверный логин или пароль')
    }
  }

  return (
    <div className="flex items-center justify-center min-h-screen bg-gray-100">
      <div className="bg-white p-8 rounded-lg shadow-md w-full max-w-md">
        <div className="mb-6 text-center">
          <h2 className="text-2xl font-bold text-blue-600">Вход в Semester League</h2>
          <p className="text-gray-600">Войдите, чтобы продолжить</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700">Логин</label>
            <div className="relative mt-1">
              <User className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
              <input
                type="text"
                className="pl-9 w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Введите логин"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">Пароль</label>
            <div className="relative mt-1">
              <Lock className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
              <input
                type="password"
                className="pl-9 w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Введите пароль"
              />
            </div>
          </div>
          {error && <div className="text-red-500 text-sm">{error}</div>}
          <button
            type="submit"
            className="w-full bg-blue-600 text-white py-2 rounded-md hover:bg-blue-700 transition flex items-center justify-center gap-2"
          >
            <ArrowRight className="w-4 h-4" /> Войти
          </button>
        </form>
        <TelegramLogin onLogin={(token) => { login(token); navigate('/') }} />
        <GoogleSignIn />
        <p className="mt-6 text-center text-sm text-gray-600">
          Нет аккаунта? <a href="/register" className="text-blue-600 hover:underline">Зарегистрироваться</a>
        </p>
      </div>
    </div>
  )
}
