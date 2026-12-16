import { useState, useEffect } from 'react'
import API from '../services/api'
import { FileText, ThumbsUp, ThumbsDown, Plus } from 'lucide-react'

const TYPES = {
  task_creation: 'Создание задачи (объём D и сложность K_hard)',
  submission_check: 'Проверка отчёта',
  defense_generate: 'Генерация вопросов защиты',
  defense_evaluate: 'Оценка открытых ответов защиты',
}

export default function Prompts() {
  const [items, setItems] = useState([])
  const [groups, setGroups] = useState([])
  const [scope, setScope] = useState('global') // global или group_id
  const [form, setForm] = useState({ prompt_type: 'submission_check', text: '', group_id: '' })
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState(null)

  useEffect(() => { load() }, [scope])

  async function load() {
    setLoading(true)
    try {
      const gid = scope === 'global' ? null : scope
      const params = gid ? { group_id: gid } : {}
      const [p, g] = await Promise.all([
        API.get('/prompts/', { params }),
        API.get('/groups/').catch(() => ({ data: [] })),
      ])
      setItems(p.data || [])
      setGroups(g.data || [])
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось загрузить промпты') } finally { setLoading(false) }
  }

  async function vote(id, choice) {
    setError(''); setSuccess('')
    try {
      await API.post('/prompts/' + id + '/vote', { choice })
      setSuccess(choice === 'yes' ? 'Голос «за» учтён' : 'Голос «против» учтён')
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось проголосовать') }
  }

  async function createVersion() {
    setError(''); setSuccess('')
    if (!form.text.trim()) { setError('Текст промпта пустой'); return }
    try {
      await API.post('/prompts/', {
        prompt_type: form.prompt_type, text: form.text,
        group_id: form.group_id ? Number(form.group_id) : null,
      })
      setForm({ prompt_type: 'submission_check', text: '', group_id: '' })
      setSuccess('Новая версия создана — она станет умолчанием после одобрения большинством')
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось создать версию') }
  }

  const grouped = {}
  for (const it of items) {
    if (!grouped[it.prompt_type]) grouped[it.prompt_type] = []
    grouped[it.prompt_type].push(it)
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><FileText className="w-6 h-6 text-blue-600" /> Промпты LLM и их версии</h1>
        <p className="text-gray-600 text-sm mt-1">
          Все промпты хранятся версиями. Новая версия вступает в силу, когда за неё проголосовало большинство электората:
          для глобальных версий — все пользователи платформы, для групповых — участники группы.
          В задаче хранятся выбранные версии, по умолчанию — последняя одобренная.
        </p>
      </div>
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-gray-700">Контур:</span>
        <button onClick={() => setScope('global')} className={'text-sm px-3 py-1.5 rounded border ' + (scope === 'global' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-gray-300')}>Глобальные (все пользователи)</button>
        {groups.map((g) => (
          <button key={g.id} onClick={() => setScope(String(g.id))} className={'text-sm px-3 py-1.5 rounded border ' + (scope === String(g.id) ? 'bg-purple-600 text-white border-purple-600' : 'bg-white border-gray-300')}>{g.name} ({g.members_count})</button>
        ))}
      </div>

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-3 flex items-center gap-2"><Plus className="w-4 h-4" /> Предложить новую версию</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
          <select value={form.prompt_type} onChange={(e) => setForm({ ...form, prompt_type: e.target.value })} className="px-3 py-2 border border-gray-300 rounded-md bg-white" data-testid="prompt-type-input">
            {Object.entries(TYPES).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          <select value={form.group_id} onChange={(e) => setForm({ ...form, group_id: e.target.value })} className="px-3 py-2 border border-gray-300 rounded-md bg-white" data-testid="prompt-group-input">
            <option value="">Глобальная версия</option>
            {groups.map((g) => <option key={g.id} value={g.id}>Группа: {g.name}</option>)}
          </select>
        </div>
        <textarea rows={6} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder="Текст нового промпта…"
          className="w-full px-3 py-2 border border-gray-300 rounded-md mb-3" data-testid="prompt-text-input" />
        <button onClick={createVersion} className="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700 text-sm font-medium">Создать версию на голосование</button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center min-h-[200px]"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" /></div>
      ) : Object.keys(grouped).length === 0 ? (
        <p className="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg p-5">В этом контуре версий пока нет.</p>
      ) : Object.entries(grouped).map(([type, rows]) => (
        <div key={type} className="bg-white border border-gray-200 rounded-lg p-5">
          <h2 className="font-bold text-gray-800 mb-3">{TYPES[type] || type}</h2>
          <div className="space-y-3">
            {rows.map((p) => (
              <div key={p.id} className={'border rounded-lg p-3 ' + (p.approved ? 'border-green-300 bg-green-50' : 'border-gray-200')}>
                <div className="flex flex-wrap justify-between gap-2 mb-1">
                  <span className="font-medium text-gray-800">Версия {p.version_number}
                    {p.approved ? <span className="ml-2 text-xs bg-green-600 text-white rounded-full px-2 py-0.5">одобрена</span> : <span className="ml-2 text-xs bg-yellow-100 text-yellow-800 border border-yellow-200 rounded-full px-2 py-0.5">на голосовании</span>}
                  </span>
                  <span className="text-xs text-gray-500">за: {p.votes_yes} · против: {p.votes_no} · электорат: {p.electorate}</span>
                </div>
                <button onClick={() => setOpenId(openId === p.id ? null : p.id)} className="text-xs text-blue-600 hover:underline mb-2">
                  {openId === p.id ? 'Скрыть текст' : 'Показать текст промпта'}
                </button>
                {openId === p.id && <pre className="whitespace-pre-wrap text-xs bg-gray-50 border border-gray-200 rounded p-3 mb-2 max-h-64 overflow-y-auto">{p.text}</pre>}
                <div className="flex gap-2">
                  <button onClick={() => vote(p.id, 'yes')} className={'text-xs px-3 py-1.5 rounded flex items-center gap-1 ' + (p.my_vote === 'yes' ? 'bg-green-600 text-white' : 'bg-green-50 border border-green-200 text-green-700 hover:bg-green-100')}>
                    <ThumbsUp className="w-3.5 h-3.5" /> За
                  </button>
                  <button onClick={() => vote(p.id, 'no')} className={'text-xs px-3 py-1.5 rounded flex items-center gap-1 ' + (p.my_vote === 'no' ? 'bg-red-600 text-white' : 'bg-red-50 border border-red-200 text-red-700 hover:bg-red-100')}>
                    <ThumbsDown className="w-3.5 h-3.5" /> Против
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
