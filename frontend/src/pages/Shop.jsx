import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import { ShoppingCart, Package, DollarSign, AlertCircle, ArrowRight, Candy, Coffee, CheckCircle, Clock } from 'lucide-react'

const CURRENCIES = [
  { code: 'chocolates', label: 'Шоколадка', plural: 'шоколадок', icon: '🍫', fallbackPrice: 500 },
  { code: 'kozinaki', label: 'Козинак', plural: 'козинаков', icon: '🥜', fallbackPrice: 400 },
  { code: 'cocoa', label: 'Какао', plural: 'какао', icon: '☕', fallbackPrice: 300 },
]

function boxEntryLabel(bi) {
  if (bi.coins_amount) return 'Монеты ×' + bi.coins_amount
  if (bi.currency_code) {
    const cur = CURRENCIES.find((c) => c.code === bi.currency_code)
    return (cur ? cur.label : bi.currency_code) + ' ×' + (bi.currency_amount || 1)
  }
  if (bi.contained_box_id) return 'Коробка ур. ' + (bi.contained_box_level || '?')
  return bi.item_name || 'Предмет'
}

function boxCoinEv(box) {
  if (!box.items) return 0
  return box.items.reduce((sum, bi) => sum + ((bi.coins_amount || 0) * bi.probability) / 100, 0)
}

export default function Shop() {
  const { refreshUser } = useAuth()
  const [items, setItems] = useState([])
  const [boxes, setBoxes] = useState([])
  const [myItems, setMyItems] = useState([])
  const [user, setUser] = useState(null)
  const [prices, setPrices] = useState({})
  const [myRedemptions, setMyRedemptions] = useState([])
  const [pendingRedemptions, setPendingRedemptions] = useState([])
  const [redeemForm, setRedeemForm] = useState({ currency: 'chocolates', amount: 1 })
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [purchaseAnim, setPurchaseAnim] = useState(null) // {icon, title, subtitle}
  const purchaseTimer = useRef(null)

  async function loadData() {
    setLoading(true)
    try {
      const results = await Promise.allSettled([
        API.get('/shop/items'),
        API.get('/shop/boxes'),
        API.get('/users/me'),
        API.get('/shop/items/mine'),
        API.get('/shop/currency/prices'),
        API.get('/shop/currency/redeem/mine'),
        API.get('/shop/currency/redeem/pending'),
      ])
      const val = (r, fallback) => (r.status === 'fulfilled' ? r.value.data : fallback)
      setItems(val(results[0], []))
      setBoxes(val(results[1], []))
      setUser(val(results[2], null))
      setMyItems(val(results[3], []))
      setPrices(val(results[4], {}))
      setMyRedemptions(val(results[5], []))
      setPendingRedemptions(val(results[6], []))
      results.forEach((r) => { if (r.status === 'rejected') console.error(r.reason) })
      if (refreshUser) refreshUser()
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  function priceOf(code) {
    const p = prices[code]
    if (p && p.price_coins) return p.price_coins
    const c = CURRENCIES.find((x) => x.code === code)
    return c ? c.fallbackPrice : 0
  }

  function iconForItem(item) {
    if (!item) return '📦'
    if (item.type === 'cosmetic') return '🎨'
    if (item.type === 'boost') return '⚡'
    if (item.type === 'strike_freeze') return '❄️'
    if (item.type === 'deadline_extend') return '📅'
    if (item.type === 'shield') return '🛡️'
    if (item.type === 'second_chance') return '🔁'
    return '📦'
  }

  function showPurchase(icon, title, subtitle) {
    if (purchaseTimer.current) clearTimeout(purchaseTimer.current)
    setPurchaseAnim({ icon, title, subtitle })
    purchaseTimer.current = setTimeout(() => setPurchaseAnim(null), 3200)
  }

  function closePurchase() {
    if (purchaseTimer.current) clearTimeout(purchaseTimer.current)
    setPurchaseAnim(null)
  }

  async function buyItem(itemId) {
    setError('')
    try {
      const res = await API.post('/shop/items/buy', { item_id: itemId })
      setMessage('Куплен предмет: ' + (res.data.item_name || 'предмет') + '. Он появится в Хранилище.')
      const boughtItem = items.find((i) => i.id === itemId)
      showPurchase(iconForItem(boughtItem), 'Куплен предмет', res.data.item_name || boughtItem?.name || 'Предмет добавлен в хранилище')
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Недостаточно монет или ошибка покупки')
    }
  }

  async function buyBox(boxId) {
    setError('')
    try {
      const res = await API.post('/shop/boxes/buy', { box_id: boxId })
      setMessage('Куплена коробка: ' + (res.data.box_name || 'коробка') + '. Откройте её в Хранилище.')
      const boughtBox = boxes.find((b) => b.id === boxId)
      showPurchase('📦', 'Куплена коробка', (res.data.box_name || boughtBox?.name || 'Коробка') + ' — откройте её в Хранилище')
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Недостаточно монет или ошибка покупки')
    }
  }

  async function buyCurrency(code) {
    setError('')
    try {
      const res = await API.post('/shop/currency/buy', { currency: code, amount: 1 })
      setMessage('Куплено: ' + code + ' ×1. Баланс: ' + res.data.balance + ', монет осталось: ' + res.data.coins)
      const cur = CURRENCIES.find((c) => c.code === code)
      showPurchase(cur ? cur.icon : '🎁', 'Куплено', (cur ? cur.label : code) + ' ×1 · баланс: ' + res.data.balance)
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось купить реальную валюту')
    }
  }

  async function createRedemption(e) {
    e.preventDefault()
    setError('')
    try {
      await API.post('/shop/currency/redeem', { currency: redeemForm.currency, amount: parseInt(redeemForm.amount, 10) || 1 })
      setMessage('Заявка на списание создана. Друзья должны подтвердить покупку в реальной жизни — после нужного числа подтверждений валюта спишется.')
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось создать заявку на списание')
    }
  }

  async function confirmRedemption(id) {
    setError('')
    try {
      const res = await API.post('/shop/currency/redeem/' + id + '/confirm')
      setMessage(res.data.status === 'completed' ? 'Покупка подтверждена, валюта списана у владельца.' : 'Подтверждение учтено (' + res.data.confirmations_count + '/' + res.data.needed_confirmations + ').')
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось подтвердить покупку')
    }
  }

  async function cancelRedemption(id) {
    setError('')
    try {
      await API.post('/shop/currency/redeem/' + id + '/cancel')
      setMessage('Заявка отменена.')
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось отменить заявку')
    }
  }

  if (loading && !user) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6 flex justify-between items-center flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-800">Магазин</h1>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-2 rounded-lg text-sm">
            <span className="font-bold text-blue-700">{user?.current_season_rating ?? 0}</span> рейтинга
            <Link to="/exchange" className="text-blue-600 hover:underline font-medium">Обменять на монеты →</Link>
          </div>
          <div className="flex items-center gap-2 bg-yellow-100 px-4 py-2 rounded-lg">
            <DollarSign className="w-5 h-5 text-yellow-600" />
            <span className="font-bold">{user?.coins ?? 0} монет</span>
          </div>
        </div>
      </div>

      <p className="text-sm text-gray-500 mb-4">
        Экономика: задачи дают <strong>рейтинг</strong> → рейтинг в одну сторону обменивается на <strong>монеты</strong> →
        за монеты покупаются коробки, дорогие предметы и реальная валюта (шоколадки, козинаки, какао).
      </p>

      {message && !purchaseAnim && (
        <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded text-blue-700 text-sm flex items-center gap-2">
          <CheckCircle className="w-4 h-4 shrink-0" /> {message}
        </div>
      )}
      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Реальная валюта */}
      <div className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
        <h3 className="font-bold mb-1 flex items-center gap-2">
          <Candy className="w-4 h-4 text-red-500" /> Реальная валюта
        </h3>
        <p className="text-xs text-gray-500 mb-4">
          Покупается за монеты дорого. Списывается после того, как друзья в реальной жизни купили вам предмет и отметили это (нужны подтверждения других игроков).
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          {CURRENCIES.map((c) => (
            <div key={c.code} className="border border-gray-200 rounded-lg p-4 flex items-center justify-between">
              <div>
                <div className="text-sm font-medium">{c.icon} {c.label}</div>
                <div className="text-xs text-gray-500">Баланс: {user?.[c.code] ?? 0} · Цена: {priceOf(c.code)} монет</div>
              </div>
              <button
                onClick={() => buyCurrency(c.code)}
                className="text-xs bg-red-100 text-red-700 px-3 py-1.5 rounded hover:bg-red-200 whitespace-nowrap"
              >
                Купить за {priceOf(c.code)}
              </button>
            </div>
          ))}
        </div>

        <form onSubmit={createRedemption} className="flex flex-wrap items-end gap-2 mb-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Валюта для списания</label>
            <select
              className="px-3 py-2 border border-gray-300 rounded-md text-sm"
              value={redeemForm.currency}
              onChange={(e) => setRedeemForm({ ...redeemForm, currency: e.target.value })}
            >
              {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Количество</label>
            <input
              type="number" min="1" max="100"
              className="w-24 px-3 py-2 border border-gray-300 rounded-md text-sm"
              value={redeemForm.amount}
              onChange={(e) => setRedeemForm({ ...redeemForm, amount: e.target.value })}
            />
          </div>
          <button type="submit" className="bg-red-600 text-white px-4 py-2 rounded-md hover:bg-red-700 text-sm flex items-center gap-1">
            <Coffee className="w-4 h-4" /> Создать заявку на списание
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-2">Мои заявки</h4>
            {myRedemptions.length === 0 ? (
              <p className="text-xs text-gray-500">Заявок нет</p>
            ) : myRedemptions.map((r) => (
              <div key={r.id} className="flex justify-between items-center text-xs border border-gray-100 rounded p-2 mb-1">
                <span>{r.currency} ×{r.amount} · {r.status} · подтверждений {r.confirmations_count}/{r.needed_confirmations}{r.confirmers && r.confirmers.length > 0 ? ' (' + r.confirmers.join(', ') + ')' : ''}</span>
                {r.status === 'pending' && (
                  <button onClick={() => cancelRedemption(r.id)} className="text-red-500 hover:underline ml-2">Отменить</button>
                )}
              </div>
            ))}
          </div>
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-2">Заявки друзей (подтвердить покупку в реале)</h4>
            {pendingRedemptions.length === 0 ? (
              <p className="text-xs text-gray-500">Нет заявок от других игроков</p>
            ) : pendingRedemptions.map((r) => (
              <div key={r.id} className="flex justify-between items-center text-xs border border-gray-100 rounded p-2 mb-1">
                <span>{r.username}: {r.currency} ×{r.amount} · {r.confirmations_count}/{r.needed_confirmations}</span>
                <button
                  onClick={() => confirmRedemption(r.id)}
                  disabled={r.confirmed_by_me}
                  className="bg-green-100 text-green-700 px-2 py-1 rounded hover:bg-green-200 disabled:opacity-60 ml-2 whitespace-nowrap"
                >
                  {r.confirmed_by_me ? 'Вы подтвердили' : 'Купил в реале'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-8">
        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h3 className="font-bold mb-2 flex items-center gap-2">
            <ShoppingCart className="w-4 h-4" /> Предметы
          </h3>
          <p className="text-xs text-gray-500 mb-3">Дорого в магазине, но иногда выпадают из коробок с очень маленькой вероятностью.</p>
          {items.map((item) => (
            <div key={item.id} className="flex justify-between items-center py-2 border-b border-gray-50 last:border-0">
              <div>
                <div className="text-sm font-medium">{item.name}</div>
                <div className="text-xs text-gray-500">{item.description || ''}</div>
              </div>
              <div className="text-right shrink-0 ml-2">
                <div className="text-sm font-bold">{item.cost_coins} монет</div>
                <button
                  onClick={() => buyItem(item.id)}
                  className="mt-1 text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded hover:bg-blue-200"
                >
                  Купить
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h3 className="font-bold mb-2 flex items-center gap-2">
            <Package className="w-4 h-4" /> Коробки
          </h3>
          <p className="text-xs text-gray-500 mb-3">Сначала покупка в магазине, потом открытие в Хранилище. В большой массе монетами возвращается ≈70% цены коробки.</p>
          {boxes.map((box) => (
            <div key={box.id} className="mb-4 last:mb-0 border-b border-gray-50 pb-3 last:border-0">
              <div className="flex justify-between items-start mb-1 gap-2">
                <div className="text-sm font-medium">{box.name}</div>
                <div className="text-xs font-bold whitespace-nowrap" style={{
                  color: box.level === 1 ? '#2563eb' : box.level === 2 ? '#16a34a' : box.level === 3 ? '#7c3aed' : '#ea580c'
                }}>Уровень {box.level}</div>
                <div className="text-xs font-bold text-amber-600 whitespace-nowrap">{box.cost_coins} монет</div>
              </div>
              <div className="text-xs text-gray-500 mb-1">{box.description || ''}</div>
              {box.cost_coins > 0 && (
                <div className="text-xs text-gray-500 mb-2">
                  Средний возврат монетами: ≈{Math.round(boxCoinEv(box))} из {box.cost_coins} ({Math.round((boxCoinEv(box) / box.cost_coins) * 100)}%)
                </div>
              )}
              <div className="text-xs text-gray-600 mb-3">
                {box.items?.map((bi, idx) => (
                  <span key={idx} className="block">
                    {boxEntryLabel(bi)} — {bi.probability}%
                  </span>
                ))}
              </div>
              <button
                onClick={() => buyBox(box.id)}
                className="mt-1 text-xs bg-amber-100 text-amber-700 px-3 py-1.5 rounded hover:bg-amber-200 flex items-center gap-1"
              >
                <ArrowRight className="w-3 h-3" />
                Купить коробку
              </button>
            </div>
          ))}
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h3 className="font-bold mb-3 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Мои предметы
          </h3>
          {myItems.filter((i) => i.is_active).length === 0 ? (
            <p className="text-xs text-gray-500">Предметов нет</p>
          ) : (
            <ul className="space-y-2">
              {Object.entries(myItems.filter((i) => i.is_active).reduce((acc, ui) => {
                const key = ui.item_code || ui.item_name
                if (!acc[key]) acc[key] = { name: ui.item_name, count: 0 }
                acc[key].count += 1
                return acc
              }, {})).map(([key, g]) => (
                <li key={key} className="flex justify-between items-center text-xs">
                  <span>{g.name}{g.count > 1 && <span className="ml-1 bg-amber-100 text-amber-800 border border-amber-200 rounded-full px-1.5 py-0.5 font-bold">×{g.count}</span>}</span>
                  <span className="text-gray-400">Активно</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 pt-4 border-t border-gray-100">
            <h4 className="text-sm font-semibold text-gray-700 mb-1 flex items-center gap-1"><Clock className="w-3 h-3" /> Коробки — в Хранилище</h4>
            <p className="text-xs text-gray-500">Купленные коробки попадают в Хранилище: там состав, шансы и кнопка открытия с анимацией.</p>
          </div>
        </div>
      </div>

      {purchaseAnim && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm"
          data-testid="purchase-animation"
          onClick={closePurchase}
        >
          <div
            className="purchase-pop relative bg-white rounded-2xl shadow-2xl w-full max-w-sm p-8 m-4 border border-amber-200 text-center overflow-visible"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative w-28 h-28 mx-auto mb-4 flex items-center justify-center">
              <span className="purchase-ring absolute inset-0 rounded-full border-4 border-amber-400" />
              <span className="purchase-ring absolute inset-0 rounded-full border-2 border-amber-300" style={{ animationDelay: '0.25s' }} />
              {['✨', '⭐', '✨', '🎉', '⭐', '✨'].map((sp, i) => (
                <span
                  key={i}
                  className="sparkle absolute text-lg"
                  style={{ left: `${12 + i * 15}%`, top: `${55 + (i % 3) * 10}%`, animationDelay: `${0.15 + i * 0.12}s` }}
                >
                  {sp}
                </span>
              ))}
              <span className="purchase-bounce text-7xl">{purchaseAnim.icon}</span>
            </div>
            <div className="text-xl font-bold text-gray-800">{purchaseAnim.title}</div>
            <p className="text-sm text-gray-600 mt-1 mb-5">{purchaseAnim.subtitle}</p>
            <div className="flex gap-2 justify-center">
              <Link to="/inventory" onClick={closePurchase} className="bg-amber-500 text-white px-4 py-2 rounded-xl hover:bg-amber-600 text-sm font-medium">
                В хранилище →
              </Link>
              <button type="button" data-testid="purchase-close" onClick={closePurchase} className="bg-gray-100 border border-gray-200 text-gray-700 px-4 py-2 rounded-xl hover:bg-gray-200 text-sm">
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
