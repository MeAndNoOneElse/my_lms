import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useState, useEffect } from 'react'
import { useAuth } from '../context/AuthContext'
import API from '../services/api'
import Avatar from './Avatar'
import {
  LayoutDashboard, LogOut, FileText, BarChart3, ShoppingCart, Trophy,
  Medal, History, User, Settings, Plus, ArrowLeft, Clock, DollarSign,
  Menu, X, Package, Key, Settings as SettingsIcon, UserCircle, Mail, Award, CalendarDays, GraduationCap, Info, Bell, Users, UsersRound, ClipboardList, Swords, FileText as PromptIcon
} from 'lucide-react'

export default function Layout() {
  const { user, logout, refreshUser } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [rightPanelOpen, setRightPanelOpen] = useState(false)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)

  const loadUnread = () => {
    API.get('/notifications/unread-count')
      .then((res) => setUnreadCount(res.data.unread || 0))
      .catch(() => {})
  }

  useEffect(() => {
    loadUnread()
    const t = setInterval(loadUnread, 30000)
    const onRead = () => loadUnread()
    window.addEventListener('notifications-read', onRead)
    return () => {
      clearInterval(t)
      window.removeEventListener('notifications-read', onRead)
    }
  }, [])

  // Шапка (рейтинг/аватар/монеты) не должна устаревать после действий на других страницах:
  // при смене маршрута перечитываем /users/me.
  useEffect(() => {
    if (user) refreshUser()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname])

  // Закрывать меню при изменении размера экрана или клике снаружи
  useEffect(() => {
    if (window.innerWidth >= 1024) {
      setMobileMenuOpen(false)
      setRightPanelOpen(false)
    }

    function handleClickOutside(event) {
      if (userMenuOpen && !event.target.closest('.group')) {
        setUserMenuOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [window.innerWidth, userMenuOpen])

  // Левое меню — только LMS. Рейтинг и настройки — в меню профиля сверху.
  const leftMenu = [
    { to: '/', icon: <LayoutDashboard className="w-5 h-5" />, label: 'Задачи' },
    { to: '/tasks/create', icon: <Plus className="w-5 h-5" />, label: 'Создать задачу' },
    { to: '/profile', icon: <FileText className="w-5 h-5" />, label: 'История сдач' },
    { to: '/logs', icon: <History className="w-5 h-5" />, label: 'Логи LLM' },
    { to: '/calendar', icon: <CalendarDays className="w-5 h-5" />, label: 'Календарь' },
    { to: '/seasons', icon: <GraduationCap className="w-5 h-5" />, label: 'Сезоны' },
    { to: '/friends', icon: <Users className="w-5 h-5" />, label: 'Друзья' },
    { to: '/groups', icon: <UsersRound className="w-5 h-5" />, label: 'Группы' },
    { to: '/quests', icon: <ClipboardList className="w-5 h-5" />, label: 'Задания недели' },
    { to: '/bets', icon: <Swords className="w-5 h-5" />, label: 'Пари' },
    { to: '/prompts', icon: <PromptIcon className="w-5 h-5" />, label: 'Промпты LLM' },
    { to: '/notifications', icon: <Bell className="w-5 h-5" />, label: 'Уведомления' },
    { to: '/info', icon: <Info className="w-5 h-5" />, label: 'Инфо' },
  ]

  // Меню пользователя (кнопка профиля в шапке): профиль, рейтинг, настройки и пр.
  const userMenu = [
    { to: '/profile/me', icon: <UserCircle className="w-4 h-4" />, label: 'Профиль' },
    { to: '/rating', icon: <BarChart3 className="w-4 h-4" />, label: 'Рейтинг' },
    { to: '/settings', icon: <SettingsIcon className="w-4 h-4" />, label: 'Настройки' },
    { to: '/invite', icon: <Mail className="w-4 h-4" />, label: 'Приглашения' },
    { to: '/achievements', icon: <Award className="w-4 h-4" />, label: 'Достижения' },
  ]

  const rightMenu = [
    { to: '/inventory', icon: <Package className="w-5 h-5" />, label: 'Хранилище' },
    { to: '/shop', icon: <ShoppingCart className="w-5 h-5" />, label: 'Магазин' },
  ]

  const handleNavClick = () => {
    if (window.innerWidth < 1024) {
      setMobileMenuOpen(false)
    }
  }

  return (
    <div className="bg-gray-50 min-h-screen">
      {/* ===== ШАПКА ===== */}
      <div className="bg-white border-b h-16 hidden md:flex items-center justify-between px-4 lg:px-6 z-30">
        {/* Левая часть: иконка профиля + название */}
        <div className="flex items-center gap-3 relative group">
          <div onClick={() => setUserMenuOpen(!userMenuOpen)} className="cursor-pointer hover:opacity-80 transition">
            <Avatar user={user} />
          </div>
          <h1 className="text-xl font-bold text-blue-600 hidden sm:block tracking-tight">
            Semester League
          </h1>
          <span className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5" title="Ваш рейтинг в текущем сезоне">
            <span className="text-blue-600">⭐</span>
            <span className="font-semibold text-gray-800 text-sm">{user?.current_season_rating ?? 0}</span>
          </span>

          {userMenuOpen && (
            <div className="absolute left-0 top-full mt-2 w-52 bg-white border border-gray-200 rounded-lg shadow-lg py-2 z-50">
              <div className="px-4 py-2 border-b border-gray-100">
                <div className="text-sm font-semibold text-gray-800">{user?.username || 'Пользователь'}</div>
              </div>
              {userMenu.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setUserMenuOpen(false)}
                  className="flex items-center gap-3 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 transition"
                >
                  {item.icon} {item.label}
                </NavLink>
              ))}
              <div className="border-t border-gray-100 my-2"></div>
              <button
                onClick={() => { logout(); navigate('/login'); setUserMenuOpen(false) }}
                className="flex items-center gap-3 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50 transition w-full text-left"
              >
                <LogOut className="w-4 h-4" /> Выйти
              </button>
            </div>
          )}
        </div>

        {/* Центр: валюты */}
        <div className="flex items-center gap-3 hidden sm:flex">
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
            <span className="text-yellow-600">🪙</span>
            <span className="font-semibold text-gray-800 text-sm">{user?.coins}</span>
          </div>
          <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
            <span className="text-red-600">🍫</span>
            <span className="font-semibold text-gray-800 text-sm">{user?.chocolates}</span>
          </div>
          <div className="bg-orange-50 border border-orange-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
            <span className="text-orange-600">🥜</span>
            <span className="font-semibold text-gray-800 text-sm">{user?.kozinaki}</span>
          </div>
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
            <span className="text-amber-700">☕</span>
            <span className="font-semibold text-gray-800 text-sm">{user?.cocoa ?? 0}</span>
          </div>
        </div>

        {/* Правая часть: выход */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => { logout(); navigate('/login') }}
            className="text-gray-600 hover:text-gray-900"
          >
            <LogOut className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Mobile Header (меню гамбургер) */}
      <div className="md:hidden flex items-center justify-between px-4 py-3 bg-white border-b z-20">
        <div className="flex items-center gap-3 relative group">
          <div onClick={() => setUserMenuOpen(!userMenuOpen)} className="cursor-pointer hover:opacity-80 transition">
            <Avatar user={user} />
          </div>
          <div className="font-bold text-blue-600 text-sm">Semester League</div>
          <span className="bg-blue-50 border border-blue-200 rounded-lg px-2 py-1 flex items-center gap-1" title="Ваш рейтинг в текущем сезоне">
            <span className="text-blue-600 text-sm">⭐</span>
            <span className="font-semibold text-gray-800 text-xs">{user?.current_season_rating ?? 0}</span>
          </span>
        </div>

        {userMenuOpen && (
          <div className="absolute left-0 top-full mt-2 w-52 bg-white border border-gray-200 rounded-lg shadow-lg py-2 z-50">
            <div className="px-4 py-2 border-b border-gray-100">
              <div className="text-sm font-semibold text-gray-800">{user?.username || 'Пользователь'}</div>
            </div>
            {userMenu.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setUserMenuOpen(false)}
                className="flex items-center gap-3 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 transition"
              >
                {item.icon} {item.label}
              </NavLink>
            ))}
            <div className="border-t border-gray-100 my-2"></div>
            <button
              onClick={() => { logout(); navigate('/login'); setUserMenuOpen(false) }}
              className="flex items-center gap-3 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50 transition w-full text-left"
            >
              <LogOut className="w-4 h-4" /> Выйти
            </button>
          </div>
        )}

        <div className="flex items-center gap-2">
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg px-2 py-1 flex items-center gap-1">
            <span className="text-yellow-600 text-sm">🪙</span>
            <span className="font-semibold text-gray-800 text-xs">{user?.coins ?? 0}</span>
          </div>
          {mobileMenuOpen ? (
            <button onClick={() => setMobileMenuOpen(false)} className="text-gray-600 hover:text-gray-900">
              <X className="w-5 h-5" />
            </button>
          ) : (
            <button onClick={() => setMobileMenuOpen(true)} className="text-gray-600 hover:text-gray-900">
              <Menu className="w-5 h-5" />
            </button>
          )}
          <button
            onClick={() => { logout(); navigate('/login') }}
            className="text-gray-600 hover:text-gray-900"
          >
            <LogOut className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Mobile Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* ===== БОКОВЫЕ ПАНЕЛИ ===== */}
      <div className="flex flex-1 h-[calc(100vh-4rem)]">

        {/* Левое меню (LMS) */}
        <aside
          className={`hidden lg:flex flex-col w-64 bg-white border-r border-gray-200 shrink-0`}
        >
          <div className="p-4 mb-4">
            <div className="text-xl font-bold text-blue-600 flex items-center gap-2">
              Semester League
            </div>
          </div>
          <nav className="space-y-1 p-3">
            {leftMenu.map((item, idx) => (
              <NavLink
                key={idx}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${isActive ? 'bg-blue-100 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`
                }
                onClick={handleNavClick}
              >
                {item.icon}
                <span className="text-sm">{item.label}</span>
                  {item.to === '/notifications' && unreadCount > 0 && (
                    <span className="ml-auto bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5">{unreadCount}</span>
                  )}
              </NavLink>
            ))}
          </nav>
        </aside>

        {/* Контент */}
        <main className={`flex-1 overflow-y-auto p-4 lg:p-6 min-h-full`}>
          <Outlet />
        </main>

        {/* Правое меню (игры) */}
        <aside
          className={`hidden lg:flex flex-col w-72 bg-white border-l border-gray-200 shrink-0`}
        >
          <div className="p-4 border-b border-gray-200">
            <h3 className="font-semibold text-gray-800 flex items-center gap-2">
              <Package className="w-4 h-4 text-blue-600" /> Магазин и хранилище
            </h3>
            <p className="text-xs text-gray-500 mt-1">Магазин, коробки и ваши предметы</p>
          </div>
          <nav className="space-y-2 p-3">
            {rightMenu.map((item, idx) => (
              <NavLink
                key={idx}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-lg transition ${isActive ? 'bg-blue-50 text-blue-600 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`
                }
              >
                {item.icon}
                <span className="text-sm">{item.label}</span>
                  {item.to === '/notifications' && unreadCount > 0 && (
                    <span className="ml-auto bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5">{unreadCount}</span>
                  )}
              </NavLink>
            ))}
          </nav>
        </aside>
      </div>

      {/* ===== МОБИЛЬНОЕ МЕНЮ ===== */}
      <div
        className={`fixed inset-y-0 left-0 z-50 w-72 bg-white border-r border-gray-200 transform transition-transform duration-300 ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'} lg:hidden`}
      >
        <div className="p-4 mb-4 border-b border-gray-200">
          <div className="text-lg font-bold text-blue-600 flex items-center gap-2">
            Semester League
          </div>
        </div>
        <nav className="space-y-1 p-3">
          {leftMenu.map((item, idx) => (
            <NavLink
              key={idx}
              to={item.to}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${isActive ? 'bg-blue-100 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`
              }
              onClick={handleNavClick}
            >
              {item.icon}
              <span className="text-sm">{item.label}</span>
                  {item.to === '/notifications' && unreadCount > 0 && (
                    <span className="ml-auto bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5">{unreadCount}</span>
                  )}
            </NavLink>
          ))}
          <div className="border-t border-gray-200 pt-3 mt-3">
            <h3 className="text-xs font-bold text-gray-400 uppercase mb-2">Магазин и хранилище</h3>
            {rightMenu.map((item, idx) => (
              <NavLink
                key={idx}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-lg transition ${isActive ? 'bg-blue-100 text-blue-600 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`
                }
                onClick={handleNavClick}
              >
                {item.icon}
                <span className="text-sm">{item.label}</span>
                  {item.to === '/notifications' && unreadCount > 0 && (
                    <span className="ml-auto bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5">{unreadCount}</span>
                  )}
              </NavLink>
            ))}
          </div>
        </nav>
        <div className="mt-auto border-t border-gray-200 pt-4 px-4">
          <div className="flex items-center gap-3 text-sm text-gray-600 mb-4">
            <User className="w-4 h-4" />
            <span>{user?.username || 'Пользователь'}</span>
          </div>
          <button
            onClick={() => { logout(); navigate('/login') }}
            className="flex items-center gap-3 px-3 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition w-full"
          >
            <LogOut className="w-4 h-4" />
            Выйти
          </button>
        </div>
      </div>

      {/* Правое мобильное меню */}
      {rightPanelOpen && (
        <div
          className="fixed inset-y-0 right-0 z-50 w-72 bg-white border-l border-gray-200 transform transition-transform duration-300 ${rightPanelOpen ? 'translate-x-0' : '-translate-x-full'} lg:hidden"
        >
          <div className="p-4 border-b border-gray-200">
            <h3 className="font-semibold text-gray-800 flex items-center gap-2">
              <Package className="w-4 h-4 text-blue-600" /> Хранилище
            </h3>
          </div>
          <nav className="space-y-2 p-3">
            {rightMenu.map((item, idx) => (
              <NavLink
                key={idx}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-lg transition ${isActive ? 'bg-blue-50 text-blue-600 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`
                }
                onClick={() => setRightPanelOpen(false)}
              >
                {item.icon}
                <span className="text-sm">{item.label}</span>
                  {item.to === '/notifications' && unreadCount > 0 && (
                    <span className="ml-auto bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5">{unreadCount}</span>
                  )}
              </NavLink>
            ))}
          </nav>
        </div>
      )}
      {rightPanelOpen && (
        <div
          className="fixed inset-0 z-49 bg-black/50 backdrop-blur-sm"
          onClick={() => setRightPanelOpen(false)}
        />
      )}
    </div>
  )
}
