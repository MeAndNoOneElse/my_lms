import { useState, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import API from '../services/api'
import { FileText, Link as LinkIcon, Upload, Loader2, CheckCircle, CheckCircle2, AlertCircle, Clock, Clock as ClockIcon, ShieldCheck, XCircle, Trophy, BarChart3 } from 'lucide-react'

const ciStatusLabels = {
  not_checked: 'не проверено',
  passed: 'пройдено',
  failed: 'ошибка',
  pending: 'ожидается или выполняется',
  canceled: 'отменено',
}

function SubmissionCI({ submissionId, gitLink, ciUrl }) {
  const [status, setStatus] = useState('not_checked')
  const [checking, setChecking] = useState(false)

  async function checkCI() {
    setChecking(true)
    try {
      const res = await API.post(`/submissions/${submissionId}/ci-status`)
      setStatus(res.data.status)
    } catch {
      setStatus('not_checked')
    } finally {
      setChecking(false)
    }
  }

  return (
    <section className="mb-6 p-4 bg-white border border-gray-200 rounded-lg">
      <h3 className="text-sm font-semibold text-gray-700 mb-2">Git и CI</h3>
      {ciUrl ? (
        <a href={ciUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 hover:underline break-all">
          {ciUrl}
        </a>
      ) : (
        <p className="text-sm text-gray-600 break-all">{gitLink}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <p role="status">CI: {checking ? 'проверяется…' : ciStatusLabels[status] || ciStatusLabels.not_checked}</p>
        {ciUrl && (
          <button
            type="button"
            disabled={checking}
            onClick={checkCI}
            className="bg-blue-600 text-white px-3 py-1.5 rounded hover:bg-blue-700 disabled:opacity-60"
          >
            Проверить CI
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-gray-500">
        {ciUrl
          ? 'Статус доступен, если провайдер показывает проверки без входа. На оценку он не влияет.'
          : 'Для проверки CI нужна ссылка на коммит с полным SHA, pull request GitHub или merge request GitLab.'}
      </p>
    </section>
  )
}

export default function Submission() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [task, setTask] = useState(null)
  const [submission, setSubmission] = useState(null)
  const [mode, setMode] = useState('form') // form | result | history
  const [reportText, setReportText] = useState('')
  const [gitLink, setGitLink] = useState('')
  const [files, setFiles] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [retryFrom, setRetryFrom] = useState(null)
  const [realScoreInput, setRealScoreInput] = useState('')
  const [hasSecondChance, setHasSecondChance] = useState(false)
  const [liveReviews, setLiveReviews] = useState(null)
  const [reviewScore, setReviewScore] = useState(80)
  const [reviewText, setReviewText] = useState('')

  useEffect(() => {
    if (id === 'new') {
      // Переход с результата проверки на форму (в т.ч. вторая попытка):
      // сбрасываем режим, иначе останется старая страница результата
      setMode('form')
      setSubmission(null)
      const urlParams = new URLSearchParams(window.location.search)
      const taskId = urlParams.get('task')
      const retryId = urlParams.get('retry_from')
      if (taskId) loadTask(taskId)
      if (retryId) loadRetrySource(retryId)
    } else {
      loadSubmission(id)
    }
  }, [id])

  async function loadRetrySource(subId) {
    try {
      const res = await API.get(`/submissions/${subId}`)
      setRetryFrom(res.data.id)
      setReportText(res.data.report_text || '')
      setGitLink(res.data.git_link || '')
    } catch (e) {
      setError('Предыдущую попытку не удалось скопировать')
    }
  }

  async function loadSecondChance() {
    try {
      const res = await API.get('/shop/items/mine')
      setHasSecondChance(res.data.some((i) => i.item_code === 'second_chance' && i.is_active))
    } catch (e) {
      setHasSecondChance(false)
    }
  }

  async function loadTask(taskId) {
    try {
      const res = await API.get(`/tasks/${taskId}`)
      setTask(res.data)
    } catch (e) {
      setError('Задача не найдена')
    }
  }

  async function loadSubmission(subId) {
    try {
      const res = await API.get(`/submissions/${subId}`)
      setSubmission(res.data)
      setMode('result')
      loadSecondChance()
      if (res.data.task_type === 'live_check') loadLiveReviews(subId)
    } catch (e) {
      setError('Сдача не найдена')
    }
  }

  async function loadLiveReviews(subId) {
    try {
      const res = await API.get(`/submissions/${subId}/reviews`)
      setLiveReviews(res.data)
    } catch (e) { /* живая проверка необязательна для отображения сдачи */ }
  }

  async function submitReview() {
    setError(''); setSuccess('')
    try {
      await API.post(`/submissions/${submission.id}/reviews`, { score: Number(reviewScore), text: reviewText })
      setSuccess('Отзыв отправлен')
      setReviewText('')
      await loadSubmission(submission.id)
      await loadLiveReviews(submission.id)
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось отправить отзыв') }
  }

  async function rateReview(reviewId, useful) {
    setError(''); setSuccess('')
    try {
      const res = await API.post(`/submissions/${submission.id}/reviews/${reviewId}/rate`, { useful })
      setSuccess(`Ревьюер получил +${res.data.reviewer_reward} рейтинга`)
      await loadLiveReviews(submission.id)
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось оценить отзыв') }
  }

  const handleFileChange = (e) => {
    const selected = Array.from(e.target.files)
    if (files.length + selected.length > 5) {
      setError('Максимум 5 файлов')
      return
    }
    let totalSize = files.reduce((acc, f) => acc + f.size, 0)
    for (const f of selected) totalSize += f.size
    if (totalSize > 50 * 1024 * 1024) {
      setError('Суммарный размер файлов превышает 50 МБ')
      return
    }
    setFiles([...files, ...selected])
  }

  const removeFile = (index) => {
    const newFiles = files.filter((_, i) => i !== index)
    setFiles(newFiles)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')
    setLoading(true)

    const taskId = id === 'new' ? new URLSearchParams(window.location.search).get('task') : id
    const formData = new FormData()
    formData.append('task_id', taskId)
    formData.append('report_text', reportText)
    formData.append('git_link', gitLink)
    if (retryFrom) formData.append('retry_from', String(retryFrom))
    files.forEach((f) => formData.append('files', f))

    try {
      const url = id === 'new' ? `/tasks/${taskId}/submit` : `/submissions/${id}`
      const res = await API.post(url, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setSubmission(res.data)
      setMode('result')
      loadSecondChance()
      setSuccess('Отчёт отправлен на проверку сервером')
      if (res.data.id) navigate('/submission/' + res.data.id, { replace: true })
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка отправки')
    } finally {
      setLoading(false)
    }
  }

  const handleCheck = async () => {
    if (!submission) return
    setLoading(true)
    try {
      await API.post(`/submissions/${submission.id}/check`)
      setSuccess('Отправлено на проверку LLM. Ожидайте результат.')
      // Опрашиваем статус каждые 3 секунды до завершения проверки LLM
      const poll = async (attemptsLeft) => {
        try {
          const res = await API.get(`/submissions/${submission.id}`)
          setSubmission(res.data)
          if (res.data.status === 'done' || res.data.status === 'error' || attemptsLeft <= 0) return
        } catch (e) {
          if (attemptsLeft <= 0) return
        }
        setTimeout(() => poll(attemptsLeft - 1), 3000)
      }
      poll(40)
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка отправки на проверку')
    } finally {
      setLoading(false)
    }
  }

  const handleRealScore = async (e) => {
    e.preventDefault()
    if (!submission) return
    setLoading(true)
    setError('')
    try {
      const res = await API.post(`/submissions/${submission.id}/real-score`, { score: parseInt(realScoreInput, 10) })
      setSubmission(res.data)
      setSuccess('Реальный результат сохранён. Итоговый рейтинг пересчитан.')
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось сохранить реальный результат')
    } finally {
      setLoading(false)
    }
  }

  // Расчёт итогового рейтинга по формуле из ТЗ
  function calcFinalScore(sub) {
    if (!sub || sub.final_score !== null && sub.final_score !== undefined) return sub.final_score
    if (!sub.d || sub.s_comp === null || sub.s_comp === undefined || sub.k_match === null || sub.k_match === undefined || sub.s_ddl === null || sub.s_ddl === undefined || sub.k_hard === null || sub.k_hard === undefined) return null
    const S_base = 10 * sub.d
    const S_comp = sub.s_comp
    const S_ddl = sub.s_ddl
    const K_match = sub.k_match
    const K_ai = Math.pow(100 - (sub.ai || 0), 2) / 10000
    if (K_match < 0.6) return 0
    return Math.round(((S_base + S_ddl + S_comp) / 3) * K_match * K_ai * sub.k_hard)
  }

  if (loading && mode === 'form') {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    )
  }

  if (id === 'new' && task) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-800">Сдача отчёта</h1>
          <p className="text-gray-600">{task.title}</p>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && <div className="text-red-500 text-sm p-3 bg-red-50 rounded">{error}</div>}
            {success && <div className="text-green-500 text-sm p-3 bg-green-50 rounded">{success}</div>}
            {retryFrom && (
              <div className="text-sm p-3 bg-purple-50 border border-purple-200 rounded text-purple-800">
                <strong>Вторая попытка:</strong> предыдущий отчёт скопирован выше — отредактируйте текст при необходимости.
                Файлы предыдущей попытки были удалены после проверки, поэтому <strong>прикрепите файлы заново</strong>.
                Предмет «Вторая попытка» спишется при отправке.
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Текст отчёта</label>
              <textarea
                rows={8}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
                value={reportText}
                onChange={(e) => setReportText(e.target.value)}
                placeholder="Опишите, что вы сделали"
              />
            </div>

            <div>
              <label htmlFor="submission-git-link" className="block text-sm font-medium text-gray-700 mb-1">Ссылка на Git (опц.)</label>
              <div className="relative mt-1">
                <LinkIcon className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
                <input
                  id="submission-git-link"
                  type="url"
                  className="pl-9 w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
                  value={gitLink}
                  onChange={(e) => setGitLink(e.target.value)}
                  placeholder="https://github.com/user/repo/pull/123"
                  aria-describedby="submission-git-link-hint"
                />
              </div>
              <p id="submission-git-link-hint" className="mt-1 text-xs text-gray-500">
                Для проверки CI укажите ссылку на точный коммит (полный SHA), pull request GitHub или merge request GitLab.
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Прикреплённые файлы (макс. 5, до 50 МБ)</label>
              <div className="flex items-center gap-4 mt-2">
                <input
                  type="file"
                  multiple
                  onChange={handleFileChange}
                  className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
                />
                <button
                  type="button"
                  onClick={() => setFiles([])}
                  className="text-xs text-red-500 hover:underline"
                >
                  Очистить все
                </button>
              </div>
              <div className="mt-2 space-y-1">
                {files.map((f, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs bg-gray-50 p-2 rounded">
                    <Upload className="w-3 h-3 text-gray-400" />
                    <span className="truncate max-w-xs">{f.name}</span>
                    <button
                      onClick={() => removeFile(i)}
                      className="text-red-500 hover:text-red-700"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-green-600 text-white py-3 rounded-md hover:bg-green-700 transition disabled:opacity-60 flex items-center justify-center gap-2 font-medium"
            >
              <Upload className="w-4 h-4" /> Отправить на проверку
            </button>
          </form>
        </div>
      </div>
    )
  }

  if (mode === 'result' && submission && id !== 'new') {
    const finalScore = calcFinalScore(submission)
    const statusLabels = {
      pending_server: 'Проверяется сервером',
      pending_llm: 'Проверяет LLM',
      done: 'Проверено',
      error: 'Ошибка',
    }

    const isDone = submission.status === 'done'

    return (
      <div className="max-w-3xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-2xl font-bold text-gray-800">Статус сдачи</h1>
          <Link to="/" className="text-blue-600 hover:underline">← Назад к задачам</Link>
        </div>

        {/* Статус сдачи */}
        <div className={`mb-6 p-4 rounded-lg border ${
          submission.status === 'done' ? 'bg-green-50 border-green-200' :
          submission.status === 'error' ? 'bg-red-50 border-red-200' :
          'bg-blue-50 border-blue-200'
        }`}>
          <div className="flex items-start gap-3">
            <div className={
              submission.status === 'done' ? 'w-10 h-10 rounded-full bg-green-100 flex items-center justify-center text-green-600' :
              submission.status === 'error' ? 'w-10 h-10 rounded-full bg-red-100 flex items-center justify-center text-red-600' :
              'w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-600'
            }>
              {submission.status === 'done' ? <CheckCircle2 className="w-5 h-5" /> :
               submission.status === 'error' ? <XCircle className="w-5 h-5" /> : <ClockIcon className="w-5 h-5 animate-spin" />}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-800 mb-1">
                {submission.status === 'done' ? '✅ Отчёт проверен' :
                 submission.status === 'error' ? '❌ Ошибка проверки' :
                 '⏳ Отчёт на проверке'}
              </h3>
              <p className="text-sm text-gray-600">{statusLabels[submission.status] || submission.status}</p>
            </div>
          </div>
        </div>

        {submission.git_link && (
          <SubmissionCI
            key={`${submission.id}:${submission.git_link}`}
            submissionId={submission.id}
            gitLink={submission.git_link}
            ciUrl={submission.git_ci_url}
          />
        )}

        {isDone && (
          <div className="mb-6">
            <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
              <Trophy className="w-4 h-4" /> Итоговый рейтинг
            </h3>
            <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg p-6">
              <div>
                <p className="text-xs text-gray-500 uppercase">Итоговый рейтинг S</p>
                <p className="text-3xl font-bold text-emerald-600">{finalScore}</p>
              </div>
              <div className="flex-1 grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-blue-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">Сложность (D)</div>
                  <div className="text-xl font-bold text-blue-600">{submission.d}</div>
                </div>
                <div className="bg-green-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">Полнота (S_comp)</div>
                  <div className="text-xl font-bold text-green-600">{submission.s_comp}</div>
                </div>
                <div className="bg-purple-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">Соответствие (K_match)</div>
                  <div className="text-xl font-bold text-purple-600">{submission.k_match}</div>
                </div>
                <div className="bg-orange-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">Использование ИИ (AI)</div>
                  <div className="text-xl font-bold text-orange-600">{submission.ai}</div>
                </div>
                <div className="bg-indigo-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">Дедлайн (S_ddl)</div>
                  <div className="text-xl font-bold text-indigo-600">{submission.s_ddl}</div>
                </div>
                <div className="bg-indigo-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">База (S_base = 10×D)</div>
                  <div className="text-xl font-bold text-indigo-600">{submission.s_base}</div>
                </div>
                <div className="bg-gray-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">К сложности (K_hard)</div>
                  <div className="text-xl font-bold text-gray-600">{submission.k_hard}</div>
                </div>
                <div className="bg-emerald-50 p-3 rounded-lg">
                  <div className="text-xs text-gray-500">К ИИ (K_ai)</div>
                  <div className="text-xl font-bold text-emerald-600">
                    {submission.ai !== null && submission.ai !== undefined
                      ? ((100 - submission.ai) ** 2 / 10000).toFixed(4)
                      : '—'}
                  </div>
                </div>
              </div>
            </div>
            <div className="mt-4 text-sm text-gray-600">
              <p>Формула: S = (S_base + S_ddl + S_comp) / 3 × K_match × K_ai × K_hard</p>
              <p>Если K_match &lt; 0.6, то S = 0</p>
            </div>
          </div>
        )}

        <div className="mb-6">
          <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
            <BarChart3 className="w-4 h-4" /> Параметры проверки LLM
          </h3>
          <div className="bg-white border border-gray-200 rounded-lg p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <h4 className="text-xs font-bold text-gray-500 uppercase mb-2">Описание задачи</h4>
                <p className="text-gray-700 whitespace-pre-wrap">{submission.task?.description || '—'}</p>
              </div>
              <div>
                <h4 className="text-xs font-bold text-gray-500 uppercase mb-2">Критерии оценивания</h4>
                <p className="text-gray-700 whitespace-pre-wrap">{submission.task?.criteria || '—'}</p>
              </div>
              {submission.justification && (
                <div className="md:col-span-2">
                  <h4 className="text-xs font-bold text-gray-500 uppercase mb-2">Обоснование LLM</h4>
                  <p className="text-gray-700 whitespace-pre-wrap bg-gray-50 p-3 rounded border border-gray-100">
                    {submission.justification}
                  </p>
                </div>
              )}
              {submission.llm_response && (
                <div className="md:col-span-2">
                  <h4 className="text-xs font-bold text-gray-500 uppercase mb-2">Ответ LLM</h4>
                  <p className="text-gray-700 text-sm whitespace-pre-wrap bg-gray-50 p-3 rounded border border-gray-100">
                    {submission.llm_response}
                  </p>
                </div>
              )}
              <div className="md:col-span-2">
                <h4 className="text-xs font-bold text-gray-500 uppercase mb-2">Модель и версия</h4>
                <p className="text-gray-700">
                  {submission.llm_model || 'nemotron-3.5-super-vl'} · версия запроса {submission.prompt_version || 1}
                </p>
              </div>
            </div>
          </div>
        </div>

        {submission.status === 'done' && (submission.final_score === 0 || (submission.k_match !== null && submission.k_match !== undefined && submission.k_match < 0.6)) && (
          <div className="mb-4 p-4 bg-purple-50 border border-purple-200 rounded-lg">
            <h3 className="text-sm font-semibold text-purple-800 mb-1">Вторая попытка</h3>
            <p className="text-sm text-purple-700 mb-3">
              Оценка 0 из-за низкого соответствия (K_match &lt; 0.6). Можно отправить попытку заново:
              предыдущий отчёт скопируется в форму, файлы нужно будет прикрепить снова.
            </p>
            {hasSecondChance ? (
              <Link
                to={'/submission/new?task=' + submission.task_id + '&retry_from=' + submission.id}
                className="inline-flex items-center gap-2 bg-purple-600 text-white px-4 py-2 rounded-md hover:bg-purple-700 transition text-sm font-medium"
              >
                🔁 Вторая попытка (скопировать и отправить заново)
              </Link>
            ) : (
              <span className="text-sm text-purple-700">
                Предмет «Вторая попытка» не куплен. <Link to="/shop" className="text-purple-700 underline font-medium">Купить в магазине</Link>
              </span>
            )}
          </div>
        )}

        {submission.status === 'done' && submission.task_type === 'simple' && (
          <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded-lg">
            <h3 className="text-sm font-semibold text-green-800 mb-1">Простая задача: реальный результат</h3>
            <p className="text-sm text-green-700 mb-3">
              Вы отметили, что написали решение (+10 рейтинга). Когда станут известны настоящие результаты,
              введите реальный результат (0–100): сверху добавится объём × 10 × сложность × (результат/100).
              {submission.real_score !== null && submission.real_score !== undefined ? ' Текущий реальный результат: ' + submission.real_score + ', доп. начислено: +' + (submission.bonus_rating || 0) + '.' : ''}
            </p>
            <form onSubmit={handleRealScore} className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-xs font-medium text-green-700 mb-1">Реальный результат (0–100)</label>
                <input
                  type="number" min="0" max="100" required
                  data-testid="real-score-input"
                  className="w-32 px-3 py-2 border border-green-300 rounded-md text-sm"
                  value={realScoreInput}
                  onChange={(e) => setRealScoreInput(e.target.value)}
                  placeholder="80"
                />
              </div>
              <button type="submit" disabled={loading} className="bg-green-600 text-white px-4 py-2 rounded-md hover:bg-green-700 transition disabled:opacity-60 text-sm font-medium">
                Сохранить реальный результат
              </button>
            </form>
          </div>
        )}

        {submission.status === 'done' && submission.task_type === 'defense' && (
          <div className="mb-4 p-4 bg-indigo-50 border border-indigo-200 rounded-lg">
            <h3 className="text-sm font-semibold text-indigo-800 mb-1">Защита работы</h3>
            {(submission.k_match === null || submission.k_match === undefined || submission.k_match < 0.6) ? (
              <p className="text-sm text-indigo-700">Защита недоступна: LLM не зачла отчёт (K_match &lt; 0.6). Попробуйте вторую попытку с предметом или сдайте заново после исправления.</p>
            ) : submission.defense_status === 'passed' ? (
              <p className="text-sm text-indigo-700">✅ Защита пройдена: правильных ответов {submission.defense_correct_count}/5, бонус +{submission.defense_bonus || 0} уже в итоговом рейтинге.</p>
            ) : (
              <>
                <p className="text-sm text-indigo-700 mb-3">
                  {submission.defense_status === 'failed'
                    ? 'Защита не пройдена (нужно минимум 3 правильных ответа из 5). Можно ответить заново.'
                    : 'Ответьте на 5 проверочных вопросов (3 тестовых и 2 открытых) на отдельной странице — можно вернуться к ней в любой момент. За каждый правильный ответ +5 рейтинга.'}
                </p>
                <Link to={'/defense/' + submission.id} className="inline-flex items-center gap-2 bg-indigo-600 text-white px-4 py-2 rounded-md hover:bg-indigo-700 transition text-sm font-medium">
                  Пройти защиту
                </Link>
              </>
            )}
          </div>
        )}

        {submission.status === 'done' && submission.task_type === 'live_check' && liveReviews && (
          <div className="mb-4 p-4 bg-purple-50 border border-purple-200 rounded-lg" data-testid="live-reviews">
            <h3 className="text-sm font-semibold text-purple-800 mb-1">🧐 Живая проверка</h3>
            <p className="text-sm text-purple-700 mb-2">
              LLM-часть: <strong>{liveReviews.llm_part}</strong> · живая часть: <strong>{liveReviews.human_part}</strong> (средняя оценка ревьюеров × доля проверивших {liveReviews.reviews_count}/{liveReviews.eligible_count}) · итого: <strong>{submission.final_score}</strong> из 200.
            </p>
            <div className="space-y-2 mb-3">
              {(liveReviews.reviews || []).map((r) => (
                <div key={r.id} className="bg-white border border-purple-100 rounded p-3 text-sm">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-gray-800">{r.reviewer_username} · {r.score}/100</span>
                    <span className="text-xs text-gray-500">{r.author_useful === null ? 'ждёт оценки автора' : r.author_useful ? `полезен (+${r.reviewer_reward})` : `не полезен (+${r.reviewer_reward})`}</span>
                  </div>
                  <p className="text-gray-600 mt-1">{r.text}</p>
                  {liveReviews.is_submitter && r.author_useful === null && (
                    <div className="flex gap-2 mt-2">
                      <button onClick={() => rateReview(r.id, true)} className="text-xs bg-green-600 text-white px-2 py-1 rounded hover:bg-green-700">Полезен (+10 ревьюеру)</button>
                      <button onClick={() => rateReview(r.id, false)} className="text-xs bg-gray-100 border border-gray-200 px-2 py-1 rounded hover:bg-gray-200">Не полезен (+5)</button>
                    </div>
                  )}
                </div>
              ))}
              {(liveReviews.reviews || []).length === 0 && <p className="text-sm text-gray-500">Отзывов пока нет — участники группы ещё не проверили работу.</p>}
            </div>
            {liveReviews.can_review && (
              <div className="bg-white border border-purple-100 rounded p-3">
                <div className="text-sm font-medium text-gray-800 mb-2">Оставить отзыв (по тем же критериям, что и LLM)</div>
                <div className="flex gap-2 mb-2">
                  <input type="number" min="0" max="100" value={reviewScore} onChange={(e) => setReviewScore(e.target.value)} className="w-24 px-2 py-1.5 border border-gray-300 rounded text-sm" data-testid="review-score-input" />
                  <span className="text-sm text-gray-500 self-center">из 100</span>
                </div>
                <textarea rows={3} value={reviewText} onChange={(e) => setReviewText(e.target.value)} placeholder="Что сделано хорошо, что не так, что улучшить…" className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm mb-2" data-testid="review-text-input" />
                <button onClick={submitReview} className="text-sm bg-purple-600 text-white px-3 py-1.5 rounded hover:bg-purple-700">Отправить отзыв</button>
              </div>
            )}
          </div>
        )}

        {submission.status === 'pending_server' && (
          <div className="flex items-center gap-3 text-sm text-blue-600 mb-4">
            <Clock className="w-4 h-4" />
            <span>Отчёт принят сервером, ожидает отправки на проверку LLM.</span>
          </div>
        )}
        {submission.status === 'pending_server' && (
          <button
            onClick={handleCheck}
            disabled={loading}
            className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition disabled:opacity-60"
          >
            Отправить на проверку LLM
          </button>
        )}

        {submission.status === 'pending_llm' && (
          <div className="flex items-center gap-3 text-sm text-blue-600 mb-4">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>LLM проверяет отчёт...</span>
          </div>
        )}

        {submission.status === 'error' && (
          <>
            <div className="flex items-center gap-3 text-sm text-red-600 mb-4">
              <AlertCircle className="w-4 h-4" />
              <span>Ошибка при проверке: {submission.llm_response || submission.justification || 'неизвестная ошибка'}</span>
            </div>
            <button
              onClick={handleCheck}
              disabled={loading}
              className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition disabled:opacity-60 text-sm font-medium"
            >
              {loading ? 'Проверяется…' : 'Повторить проверку LLM'}
            </button>
          </>
        )}
      </div>
    )
  }

  return null
}
