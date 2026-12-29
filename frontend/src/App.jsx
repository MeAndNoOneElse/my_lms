import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import Login from './pages/Login'
import Register from './pages/Register'
import TasksPage from './pages/Tasks'
import TaskCreate from './pages/TaskCreate'
import TaskDetail from './pages/TaskDetail'
import Submission from './pages/Submission'
import Rating from './pages/Rating'
import Shop from './pages/Shop'
import Profile from './pages/Profile'
import Logs from './pages/Logs'
import DeadlineExtension from './pages/DeadlineExtension'
import Exchange from './pages/Exchange'
import Invite from './pages/Invite'
import Inventory from './pages/Inventory'
import Achievements from './pages/Achievements'
import Settings from './pages/Settings'
import Seasons from './pages/Seasons'
import CalendarPage from './pages/CalendarPage'
import Defense from './pages/Defense'
import Info from './pages/Info'
import Notifications from './pages/Notifications'
import Friends from './pages/Friends'
import Groups from './pages/Groups'
import Quests from './pages/Quests'
import Bets from './pages/Bets'
import Prompts from './pages/Prompts'
import { GoogleOAuthCallback } from './components/GoogleConnect'
const StudyWeek = lazy(() => import('./pages/StudyWeek'))
const ProjectList = lazy(() => import('./pages/Projects').then((m) => ({ default: m.ProjectList })))
const NewProject = lazy(() => import('./pages/Projects').then((m) => ({ default: m.NewProject })))
const ProjectDetail = lazy(() => import('./pages/Projects').then((m) => ({ default: m.ProjectDetail })))
const Activity = lazy(() => import('./pages/Activity'))
const KnowledgeIndex = lazy(() => import('./pages/Knowledge').then((m) => ({ default: m.KnowledgeIndex })))
const KnowledgeDetail = lazy(() => import('./pages/Knowledge').then((m) => ({ default: m.KnowledgeDetail })))
const StudyChat = lazy(() => import('./pages/StudyChat'))
const Itmo = lazy(() => import('./pages/Itmo'))

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) return null
  if (!user) return <Navigate to="/login" replace />
  return children
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<p role="status" className="p-5">Загрузка страницы…</p>}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/google/oauth/callback" element={<GoogleOAuthCallback />} />
          <Route
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route path="/" element={<TasksPage />} />
            <Route path="/week" element={<StudyWeek />} />
            <Route path="/tasks/create" element={<TaskCreate />} />
            <Route path="/tasks/:id" element={<TaskDetail />} />
            <Route path="/projects" element={<ProjectList />} />
            <Route path="/projects/new" element={<NewProject />} />
            <Route path="/projects/:id" element={<ProjectDetail />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/knowledge" element={<KnowledgeIndex />} />
            <Route path="/knowledge/new" element={<KnowledgeDetail create />} />
            <Route path="/knowledge/:id" element={<KnowledgeDetail />} />
            <Route path="/study-chat" element={<StudyChat />} />
            <Route path="/itmo" element={<Itmo />} />
            <Route path="/submission/:id" element={<Submission />} />
            <Route path="/rating" element={<Rating />} />
            <Route path="/shop" element={<Shop />} />
            <Route path="/exchange" element={<Exchange />} />
            <Route path="/deadline" element={<DeadlineExtension />} />
            <Route path="/invite" element={<Invite />} />
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/achievements" element={<Achievements />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/profile/:id?" element={<Profile />} />
            <Route path="/logs" element={<Logs />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/seasons" element={<Seasons />} />
            <Route path="/info" element={<Info />} />
            <Route path="/defense/:id" element={<Defense />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/friends" element={<Friends />} />
            <Route path="/groups" element={<Groups />} />
            <Route path="/quests" element={<Quests />} />
            <Route path="/bets" element={<Bets />} />
            <Route path="/prompts" element={<Prompts />} />
          </Route>
        </Routes>
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
