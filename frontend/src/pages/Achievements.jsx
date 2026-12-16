import { useEffect, useState } from 'react'
import API from '../services/api'
import { Medal, CheckCircle, Loader2, Users } from 'lucide-react'

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V']

function holdersLine(item) {
  if (!item) return null
  return (
    <span>
      Получили: <strong className="text-gray-700">{item.holders_count}</strong>
      {item.holders && item.holders.length > 0 ? (
        <> ({item.holders.slice(0, 3).join(', ')}{item.holders.length > 3 ? ' и ещё ' + (item.holders.length - 3) : ''})</>
      ) : null}
    </span>
  )
}

function SingleCard({ a }) {
  return (
    <div className={'bg-white border rounded-lg p-4 transition ' + (a.completed ? 'border-yellow-300 bg-yellow-50' : 'border-gray-200')}>
      <div className="flex items-center gap-3 mb-2">
        <span className={'text-2xl ' + (a.completed ? 'text-yellow-500' : 'text-gray-300 grayscale')}>{a.icon || '🏅'}</span>
        <div className="min-w-0">
          <div className={'font-semibold ' + (a.completed ? 'text-gray-800' : 'text-gray-700')}>{a.name}</div>
          {a.completed && a.earned_at && (
            <div className="text-xs text-green-600">{new Date(a.earned_at).toLocaleDateString('ru-RU')}</div>
          )}
        </div>
      </div>
      <p className="text-xs text-gray-600 mb-3">{a.description}</p>
      <div className="flex justify-between text-xs text-gray-500 mb-1">
        <span>{a.completed ? 'Выполнено' : 'Прогресс'}</span>
        <span className="font-medium text-gray-700">{a.current} / {a.target} · {a.percent}%</span>
      </div>
      <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden mb-3">
        <div className={'h-full rounded-full transition-all ' + (a.completed ? 'bg-yellow-400' : 'bg-blue-500')} style={{ width: Math.min(100, a.percent) + '%' }} />
      </div>
      <div className="text-xs text-gray-500 flex items-start gap-1">
        <Users className="w-3 h-3 mt-0.5 shrink-0" />{holdersLine(a)}
      </div>
      {a.completed && (
        <span className="text-xs text-green-600 font-medium flex items-center gap-1 mt-2"><CheckCircle className="w-3 h-3" /> Получено</span>
      )}
    </div>
  )
}

function TierCard({ tiers }) {
  const sorted = [...tiers].sort((a, b) => (a.tier || 0) - (b.tier || 0))
  const done = sorted.filter((t) => t.completed)
  const highestDone = done.length ? sorted[done.length - 1] : null
  const currentTier = sorted[done.length] || null // следующая неподбитая степень
  const allDone = done.length === sorted.length && sorted.length > 0
  const focus = highestDone || currentTier || sorted[0]
  // Прогресс до следующей степени: от порога предыдущей до порога следующей
  let progressPercent = 100
  let progressLabel = 'Все степени получены'
  if (currentTier) {
    const prevTarget = highestDone ? highestDone.target : 0
    const cur = currentTier.current
    progressPercent = currentTier.target > prevTarget ? Math.max(0, Math.min(100, Math.round((cur - prevTarget) * 100 / (currentTier.target - prevTarget)))) : 0
    progressLabel = 'До степени ' + (ROMAN[currentTier.tier] || currentTier.tier)
  }
  const title = focus.family_name || focus.name
  return (
    <div className={'bg-white border rounded-lg p-4 transition ' + (allDone ? 'border-yellow-300 bg-yellow-50' : 'border-gray-200')}>
      <div className="flex items-center gap-3 mb-2">
        <span className={'text-2xl ' + (highestDone ? 'text-yellow-500' : 'text-gray-300 grayscale')}>{focus.icon || '🏅'}</span>
        <div className="min-w-0">
          <div className="font-semibold text-gray-800">{title}</div>
          <div className="text-xs text-gray-500">
            {allDone ? 'Все степени получены' : highestDone ? `Текущая степень: ${ROMAN[highestDone.tier] || highestDone.tier} · ${highestDone.name}` : 'Степени ещё нет'}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1.5 mb-3" data-testid="tier-steps">
        {sorted.map((t) => (
          <span
            key={t.code}
            title={`${t.name} — ${t.description} (порог ${t.target}, получили: ${t.holders_count})`}
            className={'w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold border ' + (t.completed ? 'bg-yellow-400 border-yellow-500 text-yellow-900' : 'bg-gray-100 border-gray-300 text-gray-500')}
          >
            {ROMAN[t.tier] || t.tier}
          </span>
        ))}
        <span className="text-xs text-gray-500 ml-1">{done.length}/{sorted.length} степ.</span>
      </div>
      <div className="flex justify-between text-xs text-gray-500 mb-1">
        <span>{progressLabel}</span>
        <span className="font-medium text-gray-700">{focus ? focus.current : 0} / {currentTier ? currentTier.target : (sorted[sorted.length - 1]?.target || 0)} · {progressPercent}%</span>
      </div>
      <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden mb-3">
        <div className={'h-full rounded-full transition-all ' + (allDone ? 'bg-yellow-400' : 'bg-blue-500')} style={{ width: progressPercent + '%' }} />
      </div>
      <div className="text-xs text-gray-500 mb-2">
        {sorted.map((t) => (
          <div key={t.code} className="flex justify-between gap-2">
            <span>{ROMAN[t.tier] || t.tier}. {t.name} ({t.target})</span>
            <span>{t.completed ? '✓' : ''} получили: {t.holders_count}</span>
          </div>
        ))}
      </div>
      <div className="text-xs text-gray-500 flex items-start gap-1">
        <Users className="w-3 h-3 mt-0.5 shrink-0" />
        <span>Высшая полученная степень{highestDone ? ' ' + (ROMAN[highestDone.tier] || highestDone.tier) : ''}: {holdersLine(highestDone || currentTier)}</span>
      </div>
      {allDone && (
        <span className="text-xs text-green-600 font-medium flex items-center gap-1 mt-2"><CheckCircle className="w-3 h-3" /> Все степени получены</span>
      )}
    </div>
  )
}

export default function Achievements() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    try {
      const res = await API.get('/achievements/progress')
      setItems(res.data)
    } catch (e) {
      console.error(e)
      setError('Не удалось загрузить достижения')
    } finally {
      setLoading(false)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )

  // Группируем степени в одну карточку семейства; одиночные — как раньше.
  const families = new Map()
  const singles = []
  for (const a of items) {
    if (a.family && a.tiers_total > 1) {
      if (!families.has(a.family)) families.set(a.family, [])
      families.get(a.family).push(a)
    } else {
      singles.push(a)
    }
  }
  const cards = [
    ...[...families.values()].map((tiers) => ({ kind: 'tier', tiers, key: 'fam-' + tiers[0].family })),
    ...singles.map((a) => ({ kind: 'single', item: a, key: a.code || String(a.id) })),
  ]
  function cardProgress(c) {
    if (c.kind === 'single') return { done: c.item.completed, percent: c.item.percent }
    const ts = [...c.tiers].sort((x, y) => (x.tier || 0) - (y.tier || 0))
    const doneCount = ts.filter((t) => t.completed).length
    const next = ts[doneCount]
    if (!next) return { done: true, percent: 100 }
    const prev = doneCount ? ts[doneCount - 1].target : 0
    const pct = next.target > prev ? Math.max(0, Math.min(100, Math.round((next.current - prev) * 100 / (next.target - prev)))) : 0
    return { done: false, percent: pct }
  }
  const sortedCards = [...cards].sort((a, b) => {
    const pa = cardProgress(a); const pb = cardProgress(b)
    if (pa.done !== pb.done) return pa.done ? 1 : -1
    return pb.percent - pa.percent
  })
  const doneCount = items.filter((a) => a.completed).length

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Medal className="w-5 h-5 text-yellow-600" /> Достижения
        </h1>
        <p className="text-gray-600">
          Получено ступеней {doneCount} из {items.length}. Некоторые достижения имеют степени (I, II, III…) — карточка одна на семейство. Ближайшие к завершению — сверху, выполненные — внизу.
        </p>
      </div>
      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {sortedCards.map((c) => c.kind === 'tier' ? <TierCard key={c.key} tiers={c.tiers} /> : <SingleCard key={c.key} a={c.item} />)}
      </div>
    </div>
  )
}
