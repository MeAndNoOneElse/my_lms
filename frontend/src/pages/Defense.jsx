import { useState, useEffect } from 'react'
import { useParams, Link } from 'react-router-dom'
import API from '../services/api'
import { ShieldCheck, Loader2, CheckCircle, XCircle, AlertTriangle, ArrowLeft } from 'lucide-react'

export default function Defense() {
  const { id } = useParams()
  const [data, setData] = useState(null)
  const [answers, setAnswers] = useState([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)

  useEffect(() => {
    loadDefense()
  }, [id])

  async function loadDefense() {
    try {
      const res = await API.get('/submissions/' + id + '/defense')
      setData(res.data)
      const current = res.data.answers || []
      setAnswers((res.data.questions || []).map((q, i) => {
        if (current[i] !== undefined && current[i] !== null) return current[i]
        return q.type === 'test' ? '' : ''
      }))
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось загрузить защиту')
    } finally {
      setLoading(false)
    }
  }

  async function generate() {
    setSubmitting(true)
    setError('')
    try {
      await API.post('/submissions/' + id + '/defense/generate')
      await loadDefense()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось сгенерировать вопросы')
    } finally {
      setSubmitting(false)
    }
  }

  async function submitAnswers(e) {
    e.preventDefault()
    setSubmitting(true)
    setError('')
    try {
      const payload = (data?.questions || []).map((q, i) => {
        if (q.type === 'test') {
          const v = answers[i]
          return v === '' || v === null || v === undefined ? null : parseInt(v, 10)
        }
        return answers[i] || ''
      })
      const res = await API.post('/submissions/' + id + '/defense/answers', { answers: payload })
      setResult(res.data)
      await loadDefense()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось отправить ответы')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
    </div>
  )

  if (error && !data) return (
    <div className="max-w-2xl mx-auto text-center py-10">
      <h2 className="text-red-600 font-semibold mb-2">Ошибка</h2>
      <p className="text-gray-600">{error}</p>
      <Link to="/" className="inline-block mt-4 bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700">К задачам</Link>
    </div>
  )

  const passed = data?.defense_status === 'passed'
  const failed = data?.defense_status === 'failed'

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6 flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <ShieldCheck className="w-6 h-6 text-indigo-600" /> Защита работы
        </h1>
        <Link to={'/submission/' + id} className="text-indigo-600 hover:underline flex items-center gap-1 text-sm font-medium">
          <ArrowLeft className="w-4 h-4" /> К результату сдачи
        </Link>
      </div>

      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />{error}</div>}

      {passed ? (
        <div className="p-5 bg-green-50 border border-green-200 rounded-lg mb-6">
          <h2 className="font-bold text-green-800 flex items-center gap-2 mb-1"><CheckCircle className="w-5 h-5" /> Защита пройдена</h2>
          <p className="text-sm text-green-700">
            Правильных ответов: {data.correct_count}/5. Бонус +{data.bonus} уже добавлен к итоговому рейтингу (текущий рейтинг: {data.final_score}).
          </p>
        </div>
      ) : failed ? (
        <div className="p-5 bg-red-50 border border-red-200 rounded-lg mb-6">
          <h2 className="font-bold text-red-700 flex items-center gap-2 mb-1"><XCircle className="w-5 h-5" /> Защита не пройдена</h2>
          <p className="text-sm text-red-600">
            Правильных ответов: {data.correct_count}/5 (нужно минимум 3). Бонус не начислен — можно ответить заново ниже.
          </p>
        </div>
      ) : (
        <p className="text-sm text-gray-600 mb-6">
          Ответьте на 5 вопросов: 3 тестовых (сервер знает правильные ответы) и 2 открытых (их проверит LLM).
          Каждый правильный ответ — <strong>+5 рейтинга</strong> к итоговой оценке, но бонус начисляется только если правильных ответов не меньше 3.
          Страницу можно покинуть и вернуться позже — вопросы и статус сохраняются.
        </p>
      )}

      {result && (
        <div className={'mb-6 p-4 rounded-lg border text-sm ' + (result.status === 'passed' ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-700')}>
          Результат: правильных ответов {result.correct_count}/5, бонус +{result.bonus}, итоговый рейтинг теперь {result.final_score}.
        </div>
      )}

      {!data.has_questions ? (
        <div className="bg-white border border-gray-200 rounded-lg p-6 text-center">
          <p className="text-gray-600 mb-4">
            {data.defense_status === 'generation_failed'
              ? 'Не удалось сгенерировать вопросы защиты. Попробуйте ещё раз.'
              : 'Вопросы защиты ещё не готовы. Обычно они генерируются сразу после успешной проверки LLM.'}
          </p>
          <button
            onClick={generate}
            disabled={submitting}
            className="bg-indigo-600 text-white px-4 py-2 rounded-md hover:bg-indigo-700 transition disabled:opacity-60 inline-flex items-center gap-2 font-medium text-sm"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            Сгенерировать вопросы защиты
          </button>
        </div>
      ) : (
        <form onSubmit={submitAnswers} className="space-y-4">
          {(data.questions || []).map((q, qi) => (
            <div key={qi} className="bg-white border border-gray-200 rounded-lg p-5">
              <div className="text-xs font-bold text-gray-500 uppercase mb-1">
                Вопрос {qi + 1} · {q.type === 'test' ? 'Тестовый' : 'Открытый'}
              </div>
              <p className="font-medium text-gray-800 mb-3">{q.question}</p>
              {q.type === 'test' ? (
                <div className="space-y-2">
                  {(q.options || []).map((opt, oi) => (
                    <label key={oi} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                      <input
                        type="radio"
                        name={'defense-q' + qi}
                        value={oi}
                        checked={String(answers[qi] ?? '') === String(oi)}
                        onChange={(e) => setAnswers(answers.map((a, i) => (i === qi ? e.target.value : a)))}
                        className="w-4 h-4 text-indigo-600"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <textarea
                  rows={3}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                  value={answers[qi] || ''}
                  onChange={(e) => setAnswers(answers.map((a, i) => (i === qi ? e.target.value : a)))}
                  placeholder="Ваш ответ"
                />
              )}
            </div>
          ))}
          {!passed && (
            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-indigo-600 text-white py-3 rounded-md hover:bg-indigo-700 transition disabled:opacity-60 flex items-center justify-center gap-2 font-medium"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Отправить ответы на проверку
            </button>
          )}
        </form>
      )}
    </div>
  )
}
