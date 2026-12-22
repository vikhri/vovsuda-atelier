export type Meeting = {
  id: number
  status: string
  starts_at: string
  n: number | null
  outcome: string | null
  decision: string | null
  outcome_author: string | null
  outcome_at: string | null
  actions: string[]
  decisions: string[]
  history: { from: string | null; to: string; starts_at: string; note: string | null; author: string; created_at: string }[]
}

export type Receipt = {
  method: string
  state: string | null
  inbound: string | null
  marks: string[]
  undo: Record<'handover_state' | 'inbound_state', { id: number; to: string | null } | null>
  history: { field: string; from: string | null; to: string | null; revert: boolean; author: string; created_at: string }[]
  shipment?: string | null
}

const stamp = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' })
/** Время записи истории: сервер хранит UTC. */
export const changedAt = (utc: string) => stamp.format(new Date(utc.replace(' ', 'T') + 'Z'))

const slot = new Intl.DateTimeFormat('ru', {
  weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
/** Время встречи: местное время ателье без пересчёта. */
export const when = (local: string) => slot.format(new Date(local.replace(' ', 'T')))

const ordinal = ['Первая', 'Вторая', 'Третья', 'Четвёртая', 'Пятая']
export const meetingTitle = (meeting: Meeting) => meeting.n
  ? (ordinal[meeting.n - 1] ?? meeting.n + '-я') + ' примерка' : 'Примерка'
