import { useState, useEffect, useCallback } from 'react'
import { Package, ArrowRight, ArrowLeft, RefreshCw } from 'lucide-react'
import API from '../services/api'

const COLORS = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
]

export function BoxRoulette({ items, onComplete, isSpinning }) {
  const [rotation, setRotation] = useState(0)
  const [resultIndex, setResultIndex] = useState(-1)

  const spin = useCallback(() => {
    const random = Math.floor(Math.random() * items.length)
    const extraRotations = 5 * 360
    const targetRotation = extraRotations + (360 - (random / items.length) * 360)
    setRotation(targetRotation)
    setResultIndex(random)
  }, [items.length])

  useEffect(() => {
    if (!isSpinning) return
    spin()
  }, [isSpinning, spin])

  useEffect(() => {
    if (resultIndex === -1) return
    const timer = setTimeout(() => {
      onComplete(items[resultIndex])
    }, 3500)
    return () => clearTimeout(timer)
  }, [resultIndex, onComplete])

  const segmentAngle = 360 / items.length
  const wheelClassName = 'w-full h-64 rounded-2xl border-4 border-gray-200 relative overflow-hidden transition-transform duration-3000 ease-out transform rotate-' + rotation + ' bg-white shadow-2xl'

  return (
    <div className="relative w-full max-w-md h-64 mx-auto group">
      <div className={wheelClassName}>
        {items.map(function(item, idx) {
          const color = COLORS[idx % COLORS.length]
          const startAngle = idx * segmentAngle
          return (
            <div
              key={idx}
              className="absolute inset-0"
              style={{
                clipPath: 'polygon(50% 50%, ' +
                  (Math.cos(((startAngle - 90) * Math.PI) / 180) * 100 + 50) + '% ' +
                  (Math.sin(((startAngle - 90) * Math.PI) / 180) * 100 + 50) + '%, ' +
                  (Math.cos(((startAngle + segmentAngle - 90) * Math.PI) / 180) * 100 + 50) + '% ' +
                  (Math.sin(((startAngle + segmentAngle - 90) * Math.PI) / 180) * 100 + 50) + '%)',
                backgroundColor: color,
              }}
            >
              <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 text-white font-bold text-xs px-2 py-1 rounded bg-black/30 whitespace-nowrap">
                {item.name}
              </div>
            </div>
          )
        })}
        <div className="absolute top-0 left-1/2 transform -translate-x-1/2 -translate-y-1/2 z-10">
          <div className="w-0 h-0 border-l-4 border-r-4 border-t-8 border-yellow-500 drop-shadow-lg" />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between">
        <span className="text-sm text-gray-600">
          {resultIndex === -1 ? 'Готов к вращению' : 'Выпадает...'}
        </span>
        {resultIndex !== -1 && (
          <div className="flex items-center gap-1">
            <RefreshCw className="w-4 h-4 text-yellow-500 animate-spin" />
            <span className="text-xs font-bold text-yellow-600">Вращение</span>
          </div>
        )}
      </div>
    </div>
  )
}

export function BoxDetailModal({ isOpen, onClose, boxId, boxName, boxLevel }) {
  const [boxItems, setBoxItems] = useState([])
  const [boxDesc, setBoxDesc] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!isOpen) return
    loadBoxData()
  }, [isOpen])

  async function loadBoxData() {
    try {
      const res = await API.get('/shop/boxes')
      var box = null
      for (var i = 0; i < res.data.length; i++) {
        if (res.data[i].id === boxId) {
          box = res.data[i]
          break
        }
      }
      if (box) {
        setBoxDesc(box.description || '')
        setBoxItems(box.items || [])
      }
    } catch (e) {
      console.error('Failed to load box data', e)
    } finally {
      setLoading(false)
    }
  }

  if (!isOpen) return null

  var totalProb = 0
  for (var i = 0; i < boxItems.length; i++) {
    totalProb += boxItems[i].probability
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative z-10 bg-white rounded-2xl shadow-2xl w-full max-w-lg m-4 border border-gray-200">
        <div className="flex items-center justify-between p-6 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <div className={
              'w-10 h-10 rounded-lg flex items-center justify-center ' +
              (boxLevel === 1 ? 'bg-blue-100 text-blue-600' :
               boxLevel === 2 ? 'bg-green-100 text-green-600' :
               boxLevel === 3 ? 'bg-purple-100 text-purple-600' :
               'bg-orange-100 text-orange-600')
            }>
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-gray-800">{boxName}</h2>
              <span className={
                'text-xs font-bold px-2 py-0.5 rounded uppercase ' +
                (boxLevel === 1 ? 'bg-blue-100 text-blue-700' :
                 boxLevel === 2 ? 'bg-green-100 text-green-700' :
                 boxLevel === 3 ? 'bg-purple-100 text-purple-700' :
                 'bg-orange-100 text-orange-700')
              }>
                Уровень {boxLevel}
              </span>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
        </div>

        {loading ? (
          <div className="p-6 flex items-center justify-center">
            <RefreshCw className="w-8 h-8 text-blue-600 animate-spin" />
          </div>
        ) : (
          <div className="p-6">
            {boxDesc && (
              <p className="text-gray-500 text-sm mb-6 italic">{boxDesc}</p>
            )}

            <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
              <Package className="w-4 h-4" /> Содержимое и вероятности
            </h3>

            {boxItems.length === 0 ? (
              <p className="text-gray-500 text-sm text-center py-4">Содержимое не найдено</p>
            ) : (
              <div className="space-y-2">
                {boxItems.map(function(bi, idx) {
                  const color = COLORS[idx % COLORS.length]
                  const isBox = !!bi.contained_box_id
                  const isCoins = !!bi.coins_amount
                  const isCurrency = !!bi.currency_code
                  const badge = isBox ? 'BOX' : isCoins ? 'COIN' : isCurrency ? 'REAL' : 'ITEM'
                  const title = isBox
                    ? ('Коробка ' + (bi.contained_box_level || '?'))
                    : isCoins
                      ? ('Монеты ×' + bi.coins_amount)
                      : isCurrency
                        ? (bi.currency_code + ' ×' + (bi.currency_amount || 1))
                        : (bi.item_name || 'Предмет')
                  const subtitle = isBox ? 'Вложенная коробка' : isCoins ? 'Монеты' : isCurrency ? 'Реальная валюта' : 'Предмет магазина'
                  return (
                    <div
                      key={idx}
                      className="flex items-center justify-between p-3 rounded-lg border border-gray-100 bg-gray-50"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded flex items-center justify-center text-white font-bold text-xs" style={{ backgroundColor: color }}>
                          {badge}
                        </div>
                        <div>
                          <div className="text-sm font-medium text-gray-800">{title}</div>
                          <div className="text-xs text-gray-500">{subtitle}</div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-bold text-gray-800">{bi.probability}%</div>
                        <div className="w-24 h-1 bg-gray-200 rounded-full overflow-hidden mt-1">
                          <div
                            className="h-full"
                            style={{ backgroundColor: color, width: Math.min(bi.probability, 100) + '%' }}
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="mt-4 pt-4 border-t border-gray-100">
              <div className="flex items-center justify-between text-xs text-gray-500">
                <span>Общая вероятность:</span>
                <span className="font-bold">{totalProb}%</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
