import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../context/AuthContext'
import API from '../services/api'
import Avatar from './Avatar'
import { Bell, CalendarDays, ClipboardList, FileText, FolderKanban, Menu, X, ChevronDown, LogOut } from 'lucide-react'

const primary = [
  ['/week', 'Моя неделя', CalendarDays],
  ['/', 'Задачи', ClipboardList, ['/tasks/', '/submission/', '/defense/']],
  ['/projects', 'Проекты', FolderKanban],
  ['/knowledge', 'База знаний', FileText],
]
const groups = [
  ['Учёба', [['/calendar', 'Календарь на месяц'], ['/itmo', 'Кабинет ИТМО'], ['/study-chat', 'Учебные чаты'], ['/activity', 'Активность ПК']]],
  ['Сообщество', [['/friends', 'Друзья'], ['/groups', 'Группы'], ['/seasons', 'Сезоны'], ['/rating', 'Рейтинг'], ['/quests', 'Задания недели'], ['/bets', 'Пари'], ['/achievements', 'Достижения']]],
  ['Магазин и предметы', [['/shop', 'Магазин'], ['/inventory', 'Хранилище'], ['/exchange', 'Обмен']]],
  ['Инструменты', [['/logs', 'Логи LLM'], ['/prompts', 'Промпты LLM'], ['/invite', 'Приглашения'], ['/info', 'О проекте']]],
]
const matches = (path, to) => path === to || (to !== '/' && path.startsWith(`${to}/`))
const itemStyle = active => `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm ${
  active ? 'bg-blue-100 text-blue-700 font-semibold' : 'text-gray-700 hover:bg-gray-100'
}`

export default function Layout() {
  const { user, logout, refreshUser } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [expanded, setExpanded] = useState({})
  const [unread, setUnread] = useState(0)
  const profile = useRef(null)
  const mobileToggle = useRef(null)
  const profileToggle = useRef(null)

  useEffect(() => {
    let active = true
    const load = () => API.get('/notifications/unread-count')
      .then(res => { if (active) setUnread(res.data.unread || 0) }).catch(() => {})
    load()
    const timer = setInterval(load, 30_000)
    window.addEventListener('notifications-read', load)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('notifications-read', load)
    }
  }, [])

  useEffect(() => {
    setMobileOpen(false)
    setMenuOpen(false)
    refreshUser()
    // Refresh the header counters on each navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  useEffect(() => {
    const onClick = event => { if (!profile.current?.contains(event.target)) setMenuOpen(false) }
    const onKey = event => {
      if (event.key !== 'Escape') return
      if (menuOpen) { setMenuOpen(false); profileToggle.current?.focus() }
      else if (mobileOpen) { setMobileOpen(false); mobileToggle.current?.focus() }
    }
    document.addEventListener('pointerdown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen, mobileOpen])

  return (
    <div className="bg-gray-50 h-[100dvh] flex flex-col overflow-hidden">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-3 focus:bg-white">К содержимому</a>
      <header className="relative z-30 flex shrink-0 items-center gap-3 justify-between border-b bg-white px-3 py-2 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button ref={mobileToggle} type="button" aria-label={mobileOpen ? 'Закрыть меню' : 'Открыть меню'}
            aria-expanded={mobileOpen} aria-controls="main-navigation" className="p-2 lg:hidden"
            onClick={() => { setMobileOpen(!mobileOpen); setMenuOpen(false) }}>
            {mobileOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
          <span className="truncate font-bold text-blue-700 sm:text-xl">Semester League</span>
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:gap-4">
          <span className="hidden text-sm text-gray-700 sm:inline" title="Рейтинг сезона">⭐ {user?.current_season_rating ?? 0}</span>
          <span className="text-sm text-gray-700" title="Монеты">🪙 {user?.coins ?? 0}</span>
          <NavLink className="relative rounded-lg p-2 hover:bg-gray-100" to="/notifications"
            aria-label={unread ? `Уведомления: ${unread} новых` : 'Уведомления'}>
            <Bell size={20} />
            {unread > 0 && <span aria-hidden="true" className="absolute right-0 top-0 rounded-full bg-red-600 px-1 text-[10px] text-white">{unread}</span>}
          </NavLink>
          <div ref={profile} className="relative">
            <button ref={profileToggle} type="button" aria-label="Меню аккаунта" aria-expanded={menuOpen} aria-controls="account-menu"
              className="rounded-full" onClick={() => { setMenuOpen(!menuOpen); setMobileOpen(false) }}>
              <Avatar user={user} />
            </button>
            {menuOpen && <div id="account-menu" className="absolute right-0 top-full mt-2 w-48 rounded-lg border bg-white p-2 shadow-lg">
              <p className="truncate px-3 py-2 text-sm font-semibold">{user?.username}</p>
              <NavLink to="/profile/me" onClick={() => setMenuOpen(false)} className={itemStyle(pathname.startsWith('/profile'))}>Профиль и сдачи</NavLink>
              <NavLink to="/settings" onClick={() => setMenuOpen(false)} className={itemStyle(pathname === '/settings')}>Настройки</NavLink>
              <button type="button" className={`${itemStyle(false)} w-full`} onClick={() => { logout(); navigate('/login') }}><LogOut size={16} /> Выйти</button>
            </div>}
          </div>
        </div>
      </header>
      <div className="relative flex flex-1 min-h-0">
        {mobileOpen && <div aria-hidden="true" className="absolute inset-0 z-10 bg-black/40 lg:hidden" onClick={() => setMobileOpen(false)} />}
        <nav id="main-navigation" aria-label="Основная навигация"
          className={`${mobileOpen ? 'absolute inset-y-0 left-0 z-20 block' : 'hidden'} w-64 shrink-0 overflow-y-auto border-r bg-white p-3 lg:static lg:block`}>
          {primary.map(([to, label, Icon, prefixes = []]) => {
            const active = matches(pathname, to) || prefixes.some(prefix => pathname.startsWith(prefix))
            return <NavLink end={to === '/'} to={to} key={to} className={itemStyle(active)} onClick={() => setMobileOpen(false)}>
              <Icon size={19} /> {label}
            </NavLink>
          })}
          <div className="mt-4 border-t pt-2">
            {groups.map(([label, links], index) => {
              const containsActive = links.some(([to]) => matches(pathname, to))
              const open = expanded[index] ?? containsActive
              return <div key={label}>
                <button type="button" aria-expanded={open} aria-controls={`section-nav-${index}`}
                  onClick={() => setExpanded(prev => ({ ...prev, [index]: !open }))}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm hover:bg-gray-100 ${containsActive ? 'font-semibold text-blue-700' : 'text-gray-600'}`}>
                  {label}<ChevronDown size={15} className={open ? 'rotate-180' : ''} />
                </button>
                <div id={`section-nav-${index}`} hidden={!open} className="pl-3">
                  {links.map(([to, name]) => <NavLink key={to} to={to} onClick={() => setMobileOpen(false)}
                    className={itemStyle(matches(pathname, to))}>{name}</NavLink>)}
                </div>
              </div>
            })}
          </div>
        </nav>
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 overflow-y-auto p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
