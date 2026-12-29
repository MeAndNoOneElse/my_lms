import { useEffect, useMemo, useState } from 'react'
import API from '../services/api'
import { formError } from '../services/formErrors'

const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const button = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50'

function duration(s) {
  if (s >= 3600) return `${Math.floor(s / 3600)} ч ${Math.floor(s % 3600 / 60)} мин`
  if (s >= 60) return `${Math.floor(s / 60)} мин ${s % 60} с`
  return `${s} с`
}

function Summary({ title, items }) {
  const max = items[0]?.[1] || 1
  return <section className={panel + ' space-y-3'}>
    <h2 className="font-semibold text-slate-800">{title}</h2>
    <p className="text-2xl font-bold">{duration(items.reduce((sum, entry) => sum + entry[1], 0))}</p>
    {!items.length && <p className="text-sm text-slate-500">Нет записей за этот период.</p>}
    <ul className="space-y-2">
      {items.slice(0, 20).map(([name, s]) => <li key={name}>
        <div className="flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 break-all">{name}</span><strong className="shrink-0">{duration(s)}</strong></div>
        <div className="mt-1 h-1 rounded bg-slate-100"><div className="h-full rounded bg-teal-600" style={{ width: `${s / max * 100}%` }} /></div>
      </li>)}
    </ul>
  </section>
}

export default function Activity() {
  const [data, setData] = useState(null)
  const [days, setDays] = useState(7)
  const [notice, setNotice] = useState('')
  const [err, setErr] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  async function refresh() {
    try {
      setErr('')
      setData((await API.get('/activity/')).data)
    } catch (error) { setErr(formError(error, 'Не удалось загрузить статистику')) }
  }
  useEffect(() => { refresh() }, [])
  const stats = useMemo(() => {
    const first = new Date()
    first.setDate(first.getDate() - days + 1)
    const keyDay = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2,'0')}-${String(first.getDate()).padStart(2,'0')}`
    const series = new Map()
    const sums = {app: new Map(), site: new Map()}
    for (const row of data?.rows || []) {
      if (row.day < keyDay) continue
      const vals = series.get(row.day) || {app: 0, site: 0}
      vals[row.kind] += row.seconds
      series.set(row.day, vals)
      sums[row.kind].set(row.name, (sums[row.kind].get(row.name) || 0) + row.seconds)
    }
    return { rows: [...series.entries()].sort((a,b) => b[0].localeCompare(a[0])),
      app: [...sums.app.entries()].sort((a,b) => b[1] - a[1]), site: [...sums.site.entries()].sort((a,b) => b[1] - a[1]) }
  }, [data, days])
  async function rotate(revoke) {
    setBusy(true); setErr(''); setNotice(''); setKey('')
    try {
      if (revoke) { await API.delete('/activity/sync-key'); setNotice('Ключ отключён. Синхронизированная статистика сохраняется.') }
      else { setKey((await API.post('/activity/sync-key')).data.key); setNotice('Скопируйте ключ в локальный трекер. Старый ключ больше не действует.') }
      await refresh()
    } catch (error) { setErr(formError(error)) } finally { setBusy(false) }
  }
  return <div className="mx-auto max-w-5xl space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-2">
      <div><p className="text-xs font-bold uppercase tracking-widest text-teal-700">Личная статистика</p>
        <h1 className="text-2xl font-bold">Активность ПК</h1>
        <p className="text-sm text-slate-600">Только ваши агрегаты из локального трекера. Приложения и вкладки учитываются отдельно.</p></div>
      <label className="text-sm">Период <select className="rounded border border-slate-300 bg-white px-2 py-1" value={days} onChange={e => setDays(Number(e.target.value))}>
        <option value="1">Сегодня</option><option value="7">7 дней</option><option value="30">30 дней</option>
      </select></label>
    </header>
    {err && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{err}</p>}
    {notice && <p role="status" className="rounded bg-teal-50 p-3 text-teal-800">{notice}</p>}
    <div className="grid gap-3 sm:grid-cols-2"><Summary title="Приложения" items={stats.app} /><Summary title="Вкладки Firefox" items={stats.site} /></div>
    <section className={panel}>
      <h2 className="font-semibold">По дням</h2>
      {!stats.rows.length ? <p className="text-sm text-slate-500">Нет синхронизированных записей.</p> :
        <table className="mt-2 w-full text-left text-sm"><thead><tr><th>Дата</th><th>Приложения</th><th>Firefox</th></tr></thead>
          <tbody>{stats.rows.map(([day, row]) => <tr key={day} className="border-t border-slate-100"><td>{day}</td><td>{duration(row.app)}</td><td>{duration(row.site)}</td></tr>)}</tbody></table>}
    </section>
    <section className={panel + ' space-y-3'}>
      <h2 className="font-semibold">Подключение трекера</h2>
      <p className="text-sm text-slate-600">{data?.received_at ? `Последняя отправка: ${new Date(data.received_at).toLocaleString('ru-RU')}` : 'Данные ещё не отправлялись.'}</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || !data} onClick={() => rotate(false)}>{data?.sync_enabled ? 'Заменить ключ синхронизации' : 'Выдать ключ синхронизации'}</button>
        {data?.sync_enabled && <button className={button} disabled={busy} onClick={() => rotate(true)}>Отозвать ключ</button>}
        <button className={button} onClick={refresh}>Обновить данные</button>
      </div>
      {key && <div className="flex flex-wrap gap-2"><input aria-label="Ключ синхронизации" className="min-w-0 flex-1 rounded border p-2 font-mono text-sm" value={key} readOnly onFocus={e => e.target.select()} />
        <button className={button} onClick={() => navigator.clipboard.writeText(key).then(() => setNotice('Ключ скопирован.')).catch(() => setNotice('Скопируйте ключ из поля вручную.'))}>Скопировать</button></div>}
    </section>
  </div>
}
