// One ephemeral handoff between education pages. Auth changes clear it.
let pending = null
function stageDraft(owner, kind, draft) {
  if (!owner) return null
  const ticket = crypto.randomUUID()
  pending = { owner, kind, ticket, draft, expires: Date.now() + 120000 }
  return ticket
}

function peekDraft(owner, ticket, kind) {
  if (!pending || pending.owner !== owner || pending.ticket !== ticket || pending.kind !== kind || pending.expires <= Date.now()) return null
  return pending.draft
}

export function stageKnowledgeDraft(owner, title, body) {
  return stageDraft(owner, 'material', { title, body })
}

export function peekKnowledgeDraft(owner, ticket) {
  return peekDraft(owner, ticket, 'material')
}

export function stageTelegramTaskDraft(owner, chat, { body, source, messageId }) {
  const title = `Задача из Telegram: ${chat.title}`
  return stageDraft(owner, 'task', {
    title: [...title].slice(0, 200).join(''),
    body,
    chatId: chat.id,
    chatTitle: chat.title,
    source,
    messageId,
  })
}

export function peekTelegramTaskDraft(owner, ticket) {
  return peekDraft(owner, ticket, 'task')
}

export function forgetKnowledgeDraft(ticket) {
  if (ticket === undefined || pending?.ticket === ticket) pending = null
}
