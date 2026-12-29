import { useState, useEffect } from 'react'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import {
  Package, AlertCircle, CheckCircle, ArrowRight, Watch, ArrowLeft
} from 'lucide-react'
import { BoxRoulette, BoxDetailModal } from '../components/BoxRoulette'

export default function Inventory() {
  const { refreshUser } = useAuth()
  const [items, setItems] = useState([])
  const [unopenedBoxes, setUnopenedBoxes] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [activeItem, setActiveItem] = useState(null)
  const [applyTarget, setApplyTarget] = useState(null)
  const [selectedBox, setSelectedBox] = useState(null)
  const [boxDetailOpen, setBoxDetailOpen] = useState(false)
  const [openingBoxId, setOpeningBoxId] = useState(null)
  const [rouletteResult, setRouletteResult] = useState(null)
  const [isSpinning, setIsSpinning] = useState(false)
  const [myTasks, setMyTasks] = useState([])

  useEffect(() => {
    loadData()
  }, [])

  async function loadData() {
    setLoading(true)
    try {
      const [itemsRes, boxesRes, tasksRes] = await Promise.all([
        API.get('/shop/items/mine'),
        API.get('/shop/boxes/unopened'),
        API.get('/tasks/').catch(() => ({ data: [] })),
      ])
      setItems(itemsRes.data)
      setUnopenedBoxes(boxesRes.data)
      setMyTasks(tasksRes.data || [])
    } catch (e) {
      setError('Не удалось загрузить хранилище')
    } finally {
      setLoading(false)
    }
  }

  // Группировка одинаковых предметов/коробок: одна карточка на вид со счётчиком (действия — по первому экземпляру)
  const groupedBoxes = Object.values(unopenedBoxes.reduce((acc, box) => {
    const key = String(box.box_id || box.box_name)
    if (!acc[key]) acc[key] = { representative: box, count: 0 }
    acc[key].count += 1
    return acc
  }, {}))
  const activeItemGroups = Object.values(items.filter((i) => i.is_active).reduce((acc, item) => {
    const key = item.item_code || ('item-' + item.item_id)
    if (!acc[key]) acc[key] = { representative: item, count: 0 }
    acc[key].count += 1
    return acc
  }, {}))
  const activeItemsTotal = items.filter((i) => i.is_active).length

  async function applyItem(itemId, targetType, targetId) {
    setError('')
    try {
      const res = await API.post('/shop/items/' + itemId + '/use', {
        target_type: targetType,
        target_id: targetId,
      })
      setSuccess('Предмет применён: ' + (res.data.message || ''))
      setActiveItem(null)
      setApplyTarget(null)
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка применения предмета')
    }
  }

  function viewBoxContents(box) {
    setSelectedBox(box)
    setBoxDetailOpen(true)
  }

  function wonLabel(r) {
    if (!r) return ''
    if (r.won_coins) return 'Монеты ×' + r.won_coins
    if (r.won_currency_code) return r.won_currency_code + ' ×' + (r.won_currency_amount || 1)
    if (r.item_name) return r.item_name
    if (r.won_box_name) return 'Вложенная коробка: ' + r.won_box_name
    return r.box_name || 'Пусто'
  }

  async function openBox(boxId) {
    setOpeningBoxId(boxId)
    setIsSpinning(true)
    setRouletteResult(null)
    setBoxDetailOpen(false)

    const request = API.post('/shop/boxes/open', { user_box_id: boxId })
    // Анимация открытия идёт параллельно запросу — результат показываем после неё
    const delay = new Promise((resolve) => setTimeout(resolve, 3400))
    try {
      const [res] = await Promise.all([request, delay])
      setRouletteResult(res.data)
      setSuccess('Выпало: ' + wonLabel(res.data))
      loadData()
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка открытия коробки')
    } finally {
      setIsSpinning(false)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-6 flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Package className="w-5 h-5 text-blue-600" /> Хранилище
        </h1>
      </div>

      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="space-y-8">
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                <Watch className="w-5 h-5 text-amber-600" /> Коробки ({unopenedBoxes.length})
              </h2>
              <p className="text-sm text-gray-500">Купите коробки в магазине и открывайте их здесь</p>
            </div>
          </div>

          {unopenedBoxes.length === 0 ? (
            <div className="bg-gray-50 rounded-xl p-8 text-center border border-gray-100">
              <Package className="w-12 h-12 text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500">У вас нет коробок</p>
              <p className="text-xs text-gray-400 mt-1">Купите коробки в магазине</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {groupedBoxes.map(({ representative: box, count: boxCount }) => (
                <div
                  key={box.id}
                  className={
                    'bg-white border rounded-xl p-4 transition ' +
                    (box.box_level === 1 ? 'border-blue-100' :
                     box.box_level === 2 ? 'border-green-100' :
                     box.box_level === 3 ? 'border-purple-100' :
                     'border-orange-100') +
                    ' hover:shadow-md cursor-pointer'
                  }
                  onClick={() => viewBoxContents(box)}
                >
                  <div className="flex items-center justify-between mb-3">
                    <div className={
                      'w-10 h-10 rounded-lg flex items-center justify-center ' +
                      (box.box_level === 1 ? 'bg-blue-100 text-blue-600' :
                       box.box_level === 2 ? 'bg-green-100 text-green-600' :
                       box.box_level === 3 ? 'bg-purple-100 text-purple-600' :
                       'bg-orange-100 text-orange-600')
                    }>
                      <Package className="w-5 h-5" />
                    </div>
                    <span className={
                      'text-xs font-bold px-2 py-0.5 rounded uppercase ' +
                      (box.box_level === 1 ? 'bg-blue-100 text-blue-700' :
                       box.box_level === 2 ? 'bg-green-100 text-green-700' :
                       box.box_level === 3 ? 'bg-purple-100 text-purple-700' :
                       'bg-orange-100 text-orange-700')
                    }>
                      Ур. {box.box_level}
                    </span>
                    {boxCount > 1 && (
                      <span data-testid="box-count" className="text-xs font-bold bg-amber-500 text-white rounded-full px-2 py-0.5">×{boxCount}</span>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-gray-800 mb-1">{box.box_name}</h3>
                  <p className="text-xs text-gray-500 mb-3">Нажмите чтобы посмотреть содержимое</p>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-gray-400">{boxCount > 1 ? `Всего: ${boxCount} шт.` : `ID #${box.id}`}</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        openBox(box.id)
                      }}
                      className="text-xs bg-amber-50 text-amber-700 px-2 py-1 rounded hover:bg-amber-100 transition"
                    >
                      Открыть
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-lg font-bold text-gray-800 mb-6 flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-gray-600" /> Предметы ({activeItemsTotal} шт. · {activeItemGroups.length} видов)
          </h2>

          {activeItemGroups.length === 0 ? (
            <div className="bg-gray-50 rounded-xl p-8 text-center border border-gray-100">
              <Package className="w-12 h-12 text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500">Предметов пока нет</p>
              <p className="text-xs text-gray-400 mt-1">Купите предметы в магазине или получите в коробках</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {activeItemGroups.map(({ representative: item, count: itemCount }) => (
                <div
                  key={item.id}
                  className={
                    'bg-white border border-gray-200 rounded-lg p-4 hover:border-blue-300 hover:shadow-md transition ' +
                    (item.is_active ? 'border-green-200 bg-green-50' : 'bg-white')
                  }
                >
                  <div className="flex items-start gap-3 relative">
                    {itemCount > 1 && (
                      <span data-testid="item-count" className="absolute -top-3 -right-2 bg-amber-500 text-white text-xs font-bold rounded-full px-2 py-0.5 shadow">×{itemCount}</span>
                    )}
                    <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center">
                      {item.item_type === 'cosmetic' && <span className="text-2xl">🎨</span>}
                      {item.item_type === 'boost' && <span className="text-2xl">⚡</span>}
                      {item.item_type === 'strike_freeze' && <span className="text-2xl">❄️</span>}
                      {item.item_type === 'deadline_extend' && <span className="text-2xl">📅</span>}
                      {item.item_type === 'shield' && <span className="text-2xl">🛡️</span>}
                      {item.item_type === 'second_chance' && <span className="text-2xl">🔁</span>}
                      {item.item_type === 'other' && <span className="text-2xl">📦</span>}
                    </div>
                    <div className="flex-1">
                      <div className="font-medium text-gray-800">{item.item_name}{itemCount > 1 && <span className="text-gray-400 font-normal"> · {itemCount} шт.</span>}</div>
                      <div className="text-xs text-gray-500 mt-1">{item.item_type}</div>
                      {item.is_active && item.item_code === 'deadline_extend' && (
                        <>
                          <button
                            onClick={() => {
                              setActiveItem(item)
                              setApplyTarget(myTasks.length > 0 ? String(myTasks[0].id) : null)
                            }}
                            className="w-full text-xs bg-blue-50 text-blue-600 px-3 py-1.5 rounded hover:bg-blue-100 border border-blue-200 mt-2"
                          >
                            <ArrowRight className="w-3 h-3 inline mr-1" /> Перенести дедлайн задачи (+7 дней)
                          </button>
                          {activeItem?.id === item.id && (
                            <div className="mt-3 p-3 bg-blue-50 rounded border border-blue-200">
                              <p className="text-sm text-gray-800 mb-2">Выберите задачу:</p>
                              <select
                                className="w-full text-sm border border-gray-300 rounded px-2 py-1 bg-white"
                                value={applyTarget || ''}
                                onChange={(e) => setApplyTarget(e.target.value)}
                              >
                                {myTasks.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.title}
                                  </option>
                                ))}
                              </select>
                              <div className="flex gap-2 mt-3">
                                <button
                                  onClick={() => applyItem(activeItem.id, 'task', applyTarget ? parseInt(applyTarget, 10) : null)}
                                  disabled={!applyTarget}
                                  className="flex-1 bg-blue-600 text-white py-2 rounded hover:bg-blue-700 text-sm font-medium disabled:opacity-60"
                                >
                                  Применить
                                </button>
                                <button
                                  onClick={() => setActiveItem(null)}
                                  className="flex-1 bg-gray-200 text-gray-700 py-2 rounded hover:bg-gray-300 text-sm font-medium"
                                >
                                  Отмена
                                </button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      {item.is_active && (item.item_code || '').startsWith('strike_freeze') && (
                        <button
                          onClick={() => applyItem(item.id, null, null)}
                          className="w-full text-xs bg-cyan-50 text-cyan-700 px-3 py-1.5 rounded hover:bg-cyan-100 border border-cyan-200 mt-2"
                        >
                          ❄️ Использовать заморозку стрика
                        </button>
                      )}
                      {item.is_active && ['boost_1x2_1d', 'shield_deadline'].includes(item.item_code) && (
                        <span className="block text-xs text-green-600 mt-2">
                          ✅ Сработает автоматически при следующей проверке отчёта
                        </span>
                      )}
                      {item.is_active && item.item_code === 'second_chance' && (
                        <span className="block text-xs text-purple-600 mt-2">
                          🔁 Используется на странице результата при оценке 0: повторная отправка с копированием попытки
                        </span>
                      )}
                      {item.is_active && item.item_type === 'cosmetic' && (
                        <button
                          onClick={async () => {
                            setError(''); setSuccess('')
                            try {
                              await API.post('/profile/me/avatar/cosmetic', { user_item_id: item.id })
                              setSuccess('Косметический аватар применён: ' + item.item_name)
                              await refreshUser()
                            } catch (err) {
                              setError(err.response?.data?.detail || 'Не удалось применить косметику')
                            }
                          }}
                          className="w-full text-xs bg-purple-50 text-purple-700 px-3 py-1.5 rounded hover:bg-purple-100 border border-purple-200 mt-2"
                        >
                          🎨 Применить как аватар профиля
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {openingBoxId && (isSpinning || rouletteResult) && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm">
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 m-4 border border-gray-200">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-gray-800">Открытие коробки</h2>
              <button
                onClick={() => {
                  setOpeningBoxId(null)
                  setRouletteResult(null)
                  setIsSpinning(false)
                }}
                className="text-gray-400 hover:text-gray-600"
              >
                <ArrowRight className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col items-center justify-center min-h-[300px]">
              {isSpinning && (
                <div className="relative text-center" data-testid="box-opening">
                  <div className="relative flex items-center justify-center min-h-[220px] w-72 mx-auto">
                    <div
                      className="box-rays absolute w-64 h-64 rounded-full"
                      style={{ background: 'repeating-conic-gradient(from 0deg, rgba(245,158,11,0.35) 0deg 12deg, rgba(245,158,11,0) 12deg 28deg)' }}
                    />
                    <div
                      className="box-flash absolute w-56 h-56 rounded-full pointer-events-none"
                      style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.98) 0%, rgba(253,224,171,0.85) 45%, rgba(253,224,171,0) 72%)' }}
                    />
                    <div className="box-shake relative z-10">
                      <span className="box-spinup inline-block text-[110px] leading-none drop-shadow-2xl">📦</span>
                    </div>
                  </div>
                  <div className="w-48 h-2 bg-gray-200 rounded-full overflow-hidden mx-auto">
                    <div className="h-full bg-amber-500 animate-pulse" style={{ width: '85%' }} />
                  </div>
                  <p className="mt-4 text-sm font-medium text-gray-600 animate-pulse">Открываем коробку… трясётся и раскручивается!</p>
                </div>
              )}

              {!isSpinning && rouletteResult && (
                <div className="flex flex-col items-center justify-center min-h-[200px] text-center" data-testid="box-reward">
                  <div className={
                    'reward-pop w-20 h-20 rounded-full flex items-center justify-center shadow-2xl border-4 text-2xl ' +
                    (rouletteResult.item_id || rouletteResult.won_coins || rouletteResult.won_currency_code ? 'bg-green-100 border-green-300 text-green-600' : 'bg-blue-100 border-blue-300 text-blue-600')
                  }>
                    {rouletteResult.won_coins ? '🪙' : rouletteResult.won_currency_code ? '🎁' : rouletteResult.item_id ? '🎁' : '📦'}
                  </div>
                  <p className="mt-4 text-xs text-gray-500 uppercase">Выпало</p>
                  <p className="mt-1 text-lg font-bold text-gray-800">{wonLabel(rouletteResult)}</p>
                  {rouletteResult.won_box_name && (
                    <p className="text-xs text-gray-500">Вложенная коробка уже в хранилище — откройте её отдельно</p>
                  )}
                </div>
              )}
            </div>

            {!isSpinning && (
              <div className="mt-6 flex gap-3">
                <button
                  onClick={() => {
                    setOpeningBoxId(null)
                    setRouletteResult(null)
                  }}
                  className="flex-1 bg-blue-600 text-white py-3 rounded-xl hover:bg-blue-700 transition font-medium"
                >
                  Закрыть
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {boxDetailOpen && selectedBox && (
        <BoxDetailModal
          isOpen={true}
          onClose={() => setBoxDetailOpen(false)}
          boxId={selectedBox.box_id}
          boxName={selectedBox.box_name}
          boxLevel={selectedBox.box_level}
        />
      )}
    </div>
  )
}
