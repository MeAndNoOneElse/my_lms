import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { formError } from '../services/formErrors'

const box = 'rounded-xl border border-slate-200 bg-white p-4 space-y-3'
const field = 'mt-1 w-full rounded-md border border-slate-300 px-3 py-2'
const button = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50'

export function CardEditor({ material }) {
  const [editing, setEditing] = useState(false)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  async function save(event) {
    event.preventDefault()
    if (busy || !confirmed || !question.trim() || !answer.trim()) return
    setBusy(true)
    setError('')
    try {
      await API.post(`/knowledge/${material.id}/cards`, { question, answer, version: material.version, confirmed })
      setQuestion('')
      setAnswer('')
      setConfirmed(false)
      setEditing(false)
      setSaved(true)
    } catch (err) {
      setError(formError(err, 'Не удалось сохранить карточку'))
    } finally {
      setBusy(false)
    }
  }

  return <section className={box}>
    <h2 className="font-semibold">Карточки из конспекта</h2>
    {saved && <p role="status" className="text-sm">Карточка сохранена. <Link className="text-teal-700 underline" to="/knowledge?view=cards">Перейти к повторению</Link></p>}
    {!editing && <button type="button" className={button} onClick={() => { setSaved(false); setEditing(true) }}>Новая карточка</button>}
    {editing && <form className="space-y-3" onSubmit={save}>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {material.body && <button type="button" className={button} disabled={busy} onClick={() => {
        setQuestion(`Что важно запомнить по теме «${material.title}»?`)
        setAnswer([...material.body].slice(0, 4000).join(''))
        setConfirmed(false)
      }}>Заполнить из текста конспекта</button>}
      <label className="block text-sm">Вопрос<input className={field} value={question} required maxLength={400} disabled={busy}
        onChange={(event) => { setQuestion(event.target.value); setConfirmed(false) }} /></label>
      <label className="block text-sm">Ответ<textarea className={field} rows={4} value={answer} required maxLength={4000} disabled={busy}
        onChange={(event) => { setAnswer(event.target.value); setConfirmed(false) }} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={(event) => setConfirmed(event.target.checked)} /> Я проверил вопрос и ответ и хочу сохранить личную карточку</label>
      <div className="flex gap-2">
        <button className={button} disabled={busy || !confirmed || !question.trim() || !answer.trim()}>Сохранить карточку</button>
        <button type="button" className={button} disabled={busy} onClick={() => {
          setEditing(false); setQuestion(''); setAnswer(''); setConfirmed(false); setError('')
        }}>Отмена</button>
      </div>
    </form>}
  </section>
}

function ReviewItem({ card, today, onReview, busy }) {
  const [revealed, setRevealed] = useState(false)
  return <li className={box}>
    <Link className="break-words text-sm text-teal-700 underline" to={`/knowledge/${card.material_id}`}>{card.material_title}</Link>
    <h2 className="whitespace-pre-wrap break-words font-semibold">{card.question}</h2>
    {revealed ? <p className="whitespace-pre-wrap break-words">{card.answer}</p>
      : <button className={button} onClick={() => setRevealed(true)}>Показать ответ</button>}
    <p className="text-sm text-slate-600">Следующий повтор: <time dateTime={card.next_review_on}>{card.next_review_on}</time></p>
    {card.last_review_on && <p className="text-sm text-slate-600">Последний повтор: <time dateTime={card.last_review_on}>{card.last_review_on}</time></p>}
    {revealed && card.next_review_on <= today && <div className="flex flex-wrap gap-2">
      <button className={button} disabled={busy} onClick={() => onReview(card, 'again')}>Не вспомнил</button>
      <button className={button} disabled={busy} onClick={() => onReview(card, 'remembered')}>Вспомнил</button>
    </div>}
  </li>
}

export function KnowledgeCards() {
  const [data, setData] = useState(null)
  const [due, setDue] = useState(true)
  const [offset, setOffset] = useState(0)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    API.get('/knowledge/cards/', { params: { due, offset }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setData(data) })
      .catch((err) => {
        if (!controller.signal.aborted) setError(formError(err, 'Не удалось загрузить карточки'))
      })
    return () => controller.abort()
  }, [due, offset, revision])

  async function review(card, result) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const { data: reviewed } = await API.post(`/knowledge/cards/${card.id}/review`, { result, version: card.version })
      setNotice(`Повтор сохранён. Следующий повтор: ${reviewed.next_review_on}.`)
      setData(null); setOffset(0); setRevision((value) => value + 1)
    } catch (err) {
      setError(formError(err, 'Не удалось сохранить повтор'))
      if (err.response?.status === 409) {
        setData(null); setOffset(0); setRevision((value) => value + 1)
      }
    } finally {
      setBusy(false)
    }
  }

  function changePage(nextOffset, nextDue = due) {
    setData(null); setError(''); setNotice(''); setOffset(nextOffset); setDue(nextDue)
  }

  return <div className="mx-auto max-w-4xl space-y-4">
    <Link className="text-sm text-teal-700 hover:underline" to="/knowledge">← База знаний</Link>
    <h1 className="text-2xl font-bold">Карточки для повторения</h1>
    <p className="text-sm text-slate-600">Создавайте личные карточки из своих конспектов. Сроки повторения считаются по UTC.</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={due} disabled={busy}
      onChange={(event) => changePage(0, event.target.checked)} /> Только пора повторять</label>
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-teal-800">{notice}</p>}
    {!data && !error && <p role="status">Загружаем карточки…</p>}
    {data && !data.items.length && <p className={box}>{due ? 'Нет карточек на повторение.' : 'Карточек пока нет.'}</p>}
    <ul className="space-y-3">
      {data?.items.map((card) => <ReviewItem key={`${card.id}:${card.version}`} card={card} today={data.today} onReview={review} busy={busy} />)}
    </ul>
    {(offset > 0 || data?.next_offset != null) && <div className="flex gap-2">
      <button className={button} disabled={!data || !offset || busy} onClick={() => changePage(Math.max(0, offset - 30))}>Назад</button>
      <button className={button} disabled={data?.next_offset == null || busy} onClick={() => changePage(data.next_offset)}>Ещё карточки</button>
    </div>}
  </div>
}
