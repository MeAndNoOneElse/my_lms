import { useState, useEffect } from 'react'
import { Link, useParams } from 'react-router-dom'
import API from '../services/api'
import Avatar from '../components/Avatar'
import { useAuth } from '../context/AuthContext'
import { FileText, Flame, Trophy, Medal, Snowflake, CalendarDays } from 'lucide-react'

function HistoryView() {
  const [submissions, setSubmissions] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadHistory()
  }, [])

  async function loadHistory() {
    try {
      // Полная история (до 100 сдач, включая простые и с защитой).
      // Раньше брали /profile/me с limit=10 — старые сдачи выпадали из списка.
      const res = await API.get('/submissions/')
      setSubmissions(res.data || [])
    } catch (e) {
      try {
        const res = await API.get('/profile/me')
        setSubmissions(res.data.recent_submissions || [])
      } catch (e2) {
        console.error('Не удалось загрузить историю сдач:', e2)
      }
    } finally {
      setLoading(false)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-5xl mx-auto">
      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h1 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <FileText className="w-5 h-5" /> История сдач
          </h1>
        </div>
        {submissions.length === 0 ? (
          <div className="px-6 py-10 text-center text-gray-500">
            <p>Сдач пока нет</p>
            <Link to="/" className="inline-block mt-3 text-blue-600 hover:underline text-sm font-medium">
              Перейти к задачам →
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">Задача</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">Тип</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">D</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">S_comp</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">K_match</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">AI</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">Рейтинг (S)</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">Статус</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">Дата</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {submissions.map((s) => (
                  <tr key={s.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      <Link to={'/submission/' + s.id} className="text-blue-600 hover:underline font-medium">
                        {s.task?.title || s.task_title || ('Задача #' + s.task_id)}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600">
                      {s.task_type === 'simple' ? 'Простая' : s.task_type === 'defense' ? 'С защитой' : 'Обычная'}
                    </td>
                    <td className="px-4 py-3">{s.d ?? '—'}</td>
                    <td className="px-4 py-3">{s.s_comp ?? '—'}</td>
                    <td className="px-4 py-3">{s.k_match ?? '—'}</td>
                    <td className="px-4 py-3">{s.ai ?? '—'}</td>
                    <td className="px-4 py-3 font-medium">{s.final_score ?? '—'}</td>
                    <td className="px-4 py-3 text-sm text-gray-600">{s.status}</td>
                    <td className="px-4 py-3 text-sm text-gray-500">{new Date(s.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function ProfileView({ userId }) {
  const { refreshUser } = useAuth()
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [activityDays, setActivityDays] = useState(new Set())
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarMsg, setAvatarMsg] = useState('')
  const [avatarError, setAvatarError] = useState('')
  const [analytics, setAnalytics] = useState(null)
  const isMine = userId === 'me'

  useEffect(() => {
    loadProfile()
  }, [userId])

  async function loadProfile() {
    try {
      const path = userId === 'me' ? '/profile/me' : '/profile/' + userId
      const res = await API.get(path)
      setProfile(res.data)
      if (userId === 'me') {
        try {
          const an = await API.get('/profile/me/analytics')
          setAnalytics(an.data)
        } catch (e) { /* аналитика необязательна */ }
      }
      const subs = res.data.recent_submissions || []
      const days = new Set()
      subs.forEach((s) => {
        const d = new Date(s.checked_at || s.created_at)
        if (!isNaN(d.getTime())) days.add(d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate())
      })
      setActivityDays(days)
      if (userId === 'me') {
        try {
          const all = await API.get('/submissions/')
          const set = new Set()
          ;(all.data || []).forEach((s) => {
            const d = new Date(s.checked_at || s.created_at)
            if (!isNaN(d.getTime())) set.add(d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate())
          })
          setActivityDays(set)
        } catch (e) { /* recent enough */ }
      }
    } catch (e) {
      console.error('Не удалось загрузить профиль:', e)
    } finally {
      setLoading(false)
    }
  }

  async function uploadAvatar() {
    if (!avatarFile) return
    setAvatarError(''); setAvatarMsg('')
    try {
      const fd = new FormData()
      fd.append('avatar_file', avatarFile)
      await API.post('/profile/me/avatar', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      setAvatarMsg('Аватар обновлён')
      setAvatarFile(null)
      await refreshUser()
      await loadProfile()
    } catch (e) {
      setAvatarError(e.response?.data?.detail || 'Не удалось загрузить аватар')
    }
  }

  async function applyCosmetic(userItemId) {
    setAvatarError(''); setAvatarMsg('')
    try {
      await API.post('/profile/me/avatar/cosmetic', { user_item_id: userItemId })
      setAvatarMsg('Косметический аватар применён')
      await refreshUser()
      await loadProfile()
    } catch (e) {
      setAvatarError(e.response?.data?.detail || 'Не удалось применить косметику')
    }
  }

  async function resetAvatar() {
    setAvatarError(''); setAvatarMsg('')
    try {
      await API.delete('/profile/me/avatar')
      setAvatarMsg('Аватар сброшен к букве ника')
      await refreshUser()
      await loadProfile()
    } catch (e) {
      setAvatarError(e.response?.data?.detail || 'Не удалось сбросить аватар')
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  if (!profile) return <div className="text-gray-500">Профиль не найден</div>

  const u = profile.user
  const achievements = profile.achievements || []
  const last14 = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    last14.push(d)
  }

  return (
    <div className="max-w-4xl mx-auto">
      <div className="bg-white border border-gray-200 rounded-lg p-6 mb-6">
        <div className="flex items-center gap-4 mb-4">
          <Avatar user={u} sizeClass="w-14 h-14 text-xl" />
          <div>
            <h1 className="text-2xl font-bold text-gray-800">{u.username}</h1>
            <p className="text-gray-600 text-sm">{u.is_invited ? 'Приглашённый участник' : 'Участник Semester League'}</p>
            {u.invited_by_id && <p className="text-xs text-gray-400 mt-1">Приглашён пользователем #{u.invited_by_id}</p>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5 text-sm font-medium text-blue-700">⭐ Рейтинг сезона: {u.current_season_rating ?? 0}</span>
          <span className="bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-1.5 text-sm font-medium text-yellow-700">🪙 Монеты: {u.coins ?? 0}</span>
          <span className="bg-red-50 border border-red-200 rounded-lg px-3 py-1.5 text-sm font-medium text-red-600">🍫 Шоколадки: {u.chocolates ?? 0}</span>
          <span className="bg-orange-50 border border-orange-200 rounded-lg px-3 py-1.5 text-sm font-medium text-orange-600">🥜 Козинаки: {u.kozinaki ?? 0}</span>
          <span className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 text-sm font-medium text-amber-700">☕ Какао: {u.cocoa ?? 0}</span>
        </div>
        {isMine && <Link to="/profile" className="mt-4 inline-block text-sm font-medium text-blue-700 hover:underline">История сдач</Link>}
      </div>

      {isMine && (
        <div className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
          <h2 className="font-bold text-gray-800 mb-1">Аватар профиля</h2>
          <p className="text-xs text-gray-500 mb-3">Загрузите своё фото (png/jpg/gif/webp, до 5 МБ) или примените косметический предмет из хранилища.</p>
          {avatarMsg && <div className="mb-3 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{avatarMsg}</div>}
          {avatarError && <div className="mb-3 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{avatarError}</div>}
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => setAvatarFile(e.target.files?.[0] || null)} className="text-sm" data-testid="avatar-file-input" />
            <button onClick={uploadAvatar} disabled={!avatarFile} className="text-sm bg-blue-600 text-white px-3 py-1.5 rounded hover:bg-blue-700 disabled:opacity-50">Загрузить аватар</button>
            {u.avatar && <button onClick={resetAvatar} className="text-sm bg-gray-100 text-gray-700 px-3 py-1.5 rounded hover:bg-gray-200 border border-gray-200">Сбросить аватар</button>}
          </div>
          <div>
            <div className="text-sm font-medium text-gray-700 mb-2">Косметика из хранилища</div>
            {(profile.items || []).filter((i) => i.item_type === 'cosmetic' && i.is_active).length === 0 ? (
              <p className="text-xs text-gray-500">Косметических предметов пока нет — их можно купить в магазине или выиграть из коробок.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {(profile.items || []).filter((i) => i.item_type === 'cosmetic' && i.is_active).map((i) => (
                  <button key={i.id} onClick={() => applyCosmetic(i.id)} className="text-xs bg-purple-50 border border-purple-200 text-purple-700 rounded-lg px-3 py-1.5 hover:bg-purple-100" title={i.item_name}>
                    🎨 Применить: {i.item_name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-gradient-to-br from-orange-50 to-red-50 border border-orange-200 rounded-lg p-5 text-center">
          <Flame className="w-8 h-8 text-orange-500 mx-auto mb-2" />
          <div className="text-4xl font-bold text-orange-600">{u.streak ?? 0}</div>
          <div className="text-sm text-gray-600 font-medium">дней стрика подряд</div>
          {u.streak_frozen_until && (
            <div className="text-xs text-cyan-700 flex items-center justify-center gap-1 mt-2">
              <Snowflake className="w-3 h-3" /> Заморожен до {u.streak_frozen_until}
            </div>
          )}
        </div>
        <div className="bg-white border border-gray-200 rounded-lg p-5 text-center">
          <Trophy className="w-8 h-8 text-blue-600 mx-auto mb-2" />
          <div className="text-4xl font-bold text-blue-600">{u.current_season_rating ?? 0}</div>
          <div className="text-sm text-gray-600 font-medium">рейтинга в сезоне</div>
          <div className="text-xs text-gray-500 mt-1">обменивается на монеты 1:1</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-lg p-5 text-center">
          <Medal className="w-8 h-8 text-yellow-600 mx-auto mb-2" />
          <div className="text-4xl font-bold text-yellow-600">{achievements.length}</div>
          <div className="text-sm text-gray-600 font-medium">достижений получено</div>
          <Link to="/achievements" className="text-xs text-blue-600 hover:underline mt-1 inline-block">Смотреть достижения →</Link>
        </div>
      </div>

      {isMine && analytics && (
        <div className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
          <h2 className="font-bold text-gray-800 mb-1">📊 Личная аналитика</h2>
          <p className="text-xs text-gray-500 mb-3">Зачем это нужно: видно, по каким предметам вы набираете рейтинг, а где средний балл низкий — именно туда стоит вложить следующую сдачу, а не распыляться.</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 text-center">
            <div className="bg-gray-50 rounded-lg p-3"><div className="text-xl font-bold text-gray-800">{analytics.total_submissions}</div><div className="text-xs text-gray-500">зачтённых сдач</div></div>
            <div className="bg-gray-50 rounded-lg p-3"><div className="text-xl font-bold text-gray-800">{analytics.avg_score}</div><div className="text-xs text-gray-500">средний балл сдачи</div></div>
            <div className="bg-gray-50 rounded-lg p-3"><div className="text-xl font-bold text-gray-800">{analytics.best_score}</div><div className="text-xs text-gray-500">лучшая сдача</div></div>
            <div className="bg-gray-50 rounded-lg p-3"><div className="text-xl font-bold text-gray-800">{analytics.reviews_given}</div><div className="text-xs text-gray-500">отзывов дано (живая проверка)</div></div>
          </div>
          {(analytics.by_subject || []).length > 0 ? (
            <div className="space-y-2">
              {analytics.by_subject.map((row) => {
                const maxRating = Math.max(...analytics.by_subject.map((x) => x.rating), 1)
                const weak = (analytics.weak_subjects || []).some((w) => w.name === row.name)
                return (
                  <div key={row.name}>
                    <div className="flex justify-between text-sm"><span className="text-gray-700">{row.name} <span className="text-gray-400">· {row.count} сдач · средний {row.avg}</span>{weak && <span className="ml-2 text-xs bg-orange-100 text-orange-700 border border-orange-200 rounded-full px-2 py-0.5">стоит повторить</span>}</span><span className="font-medium text-gray-700">{row.rating}</span></div>
                    <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden"><div className={'h-full rounded-full ' + (weak ? 'bg-orange-400' : 'bg-blue-500')} style={{ width: Math.round(row.rating * 100 / maxRating) + '%' }} /></div>
                  </div>
                )
              })}
            </div>
          ) : <p className="text-sm text-gray-500">Сдач с привязанным предметом пока нет — аналитика появится после первых зачтённых задач.</p>}
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
        <h2 className="font-bold text-gray-800 flex items-center gap-2 mb-1">
          <CalendarDays className="w-5 h-5 text-orange-500" /> Активность за последние 14 дней
        </h2>
        <p className="text-xs text-gray-500 mb-3">
          Последняя сдача: {u.last_submission_date || '—'} · закрашен день, когда была сдача/проверка
        </p>
        <div className="flex gap-1.5 flex-wrap">
          {last14.map((d) => {
            const key = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate()
            const active = activityDays.has(key)
            return (
              <div
                key={key}
                title={d.toLocaleDateString('ru-RU')}
                className={'w-9 h-9 rounded-lg flex items-center justify-center text-xs font-medium ' + (active ? 'bg-orange-500 text-white' : 'bg-gray-100 text-gray-400')}
              >
                {d.getDate()}
              </div>
            )
          })}
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-2 flex items-center gap-2">
          <Trophy className="w-5 h-5 text-yellow-600" /> Последние достижения
        </h2>
        {achievements.length === 0 ? (
          <p className="text-sm text-gray-500">Достижений пока нет — сдавайте задачи, открывайте коробки и выполняйте условия на странице достижений.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {achievements.slice(0, 8).map((a) => (
              <span key={a.id} className="inline-flex items-center gap-1 text-xs bg-yellow-50 border border-yellow-200 text-yellow-800 rounded-full px-3 py-1.5">
                {a.achievement_icon || '🏅'} {a.achievement_name}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default function Profile() {
  const { id } = useParams()
  // /profile без параметра — история сдач (левое меню);
  // /profile/me и /profile/:id — профиль участника со стриком (меню профиля сверху)
  if (id === undefined) return <HistoryView />
  return <ProfileView userId={id} />
}
