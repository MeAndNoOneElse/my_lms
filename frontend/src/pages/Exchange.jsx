import { useState, useEffect } from 'react'
import API from '../services/api'
import { DollarSign, ArrowRight, AlertCircle, CheckCircle } from 'lucide-react'

export default function Exchange() {
  const [user, setUser] = useState(null)
  const [ratingAmount, setRatingAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function loadUser() {
    try {
      const res = await API.get('/users/me')
      setUser(res.data)
    } catch (e) {
      console.error(e)
    }
  }

  async function exchange() {
    setMessage('')
    setError('')
    const amount = parseInt(ratingAmount, 10)
    if (!amount || amount <= 0) {
      setError('Введите корректную сумму')
      return
    }
    if (!user || user.current_season_rating < amount) {
      setError('Недостаточно рейтинга')
      return
    }
    setLoading(true)
    try {
      const res = await API.post('/exchange/rating-to-coins', { rating_amount: amount })
      setMessage(`Обменено: ${res.data.coins_added} монет. Осталось рейтинга: ${res.data.remaining_rating}`)
      setRatingAmount('')
      loadUser()
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка обмена')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadUser()
  }, [])

  if (!user) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6 flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <DollarSign className="w-5 h-5 text-yellow-600" /> Обмен рейтинга на монеты
        </h1>
        <div className="text-right">
          <div className="text-lg font-bold text-blue-600">{user.current_season_rating}</div>
          <div className="text-sm text-gray-500">рейтинга сезона</div>
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg p-6">
        <div className="mb-4">
          <p className="text-sm text-gray-500">
            Курс обмена: 1 рейтинг = 1 монета. Монеты можно потратить в магазине на предметы и коробки.
          </p>
        </div>

        <form onSubmit={(e) => { e.preventDefault(); exchange() }} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Сумма рейтинга для обмена</label>
            <input
              type="number"
              min="1"
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
              value={ratingAmount}
              onChange={(e) => setRatingAmount(e.target.value)}
              placeholder="0"
            />
          </div>
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">
              {error}
            </div>
          )}
          {message && (
            <div className="p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm flex items-center gap-2">
              <CheckCircle className="w-4 h-4" />
              {message}
            </div>
          )}
          <button
            type="submit"
            disabled={loading || !ratingAmount}
            className="w-full bg-yellow-600 text-white py-3 rounded-md hover:bg-yellow-700 transition disabled:opacity-60 flex items-center justify-center gap-2 font-medium"
          >
            {loading ? <ArrowRight className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
            Обменять на монеты
          </button>
        </form>

        <div className="mt-6 pt-6 border-t border-gray-200">
          <h3 className="text-sm font-medium text-gray-600 mb-3">Ваш баланс</h3>
          <div className="flex gap-4">
            <div className="bg-gray-100 p-4 rounded-lg text-center">
              <div className="text-lg font-bold">{user.coins}</div>
              <div className="text-xs text-gray-500">монет</div>
            </div>
            <div className="bg-red-50 p-4 rounded-lg text-center">
              <div className="text-lg font-bold text-red-600">{user.chocolates}</div>
              <div className="text-xs text-gray-500">🍫 шоколадок</div>
            </div>
            <div className="bg-orange-50 p-4 rounded-lg text-center">
              <div className="text-lg font-bold text-orange-600">{user.kozinaki}</div>
              <div className="text-xs text-gray-500">🥜 козинаков</div>
            </div>
            <div className="bg-amber-50 p-4 rounded-lg text-center">
              <div className="text-lg font-bold text-amber-700">{user.cocoa ?? 0}</div>
              <div className="text-xs text-gray-500">☕ какао</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
