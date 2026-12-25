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

/** Расчёты по заказу, только администратору. */
export type Billing = {
  price: number
  deposit: number
  delivery: number
  staged: boolean
  paid: number
  balance: number
  payments: { uuid: string; amount: number; created_at: string; manual: boolean }[]
  invoice: { id: number; kind: string; amount: number; delivery: number; created_at: string; paying: boolean } | null
  offer: { kind?: string; work?: number; reason?: string } | null
  terms_at: string | null
  cancel: { reason: string; author: string; created_at: string } | null
  can_cancel: boolean
  refunds: { amount: number; returned: number; withheld: number; reason: string; author: string; created_at: string
    state: 'done' | 'waiting' | 'failed'; failed: { id: number; amount: number; error: string }[] }[]
  refundable: number | null
  receipts: { id: number; kind: 'payment' | 'refund' | 'closing'; amount: number; created_at: string
    state: 'new' | 'pending' | 'succeeded' | 'failed' | 'manual'; error: string | null }[]
}

const rub = new Intl.NumberFormat('ru', { style: 'currency', currency: 'RUB' })
const whole = new Intl.NumberFormat('ru', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 })
/** Копейки показываем, только если они есть. */
export const money = (kopecks: number) => (kopecks % 100 ? rub : whole).format(kopecks / 100)

export type Receipt = {
  awaiting_payment: boolean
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

const near = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** То же короче, для журналов: год нужен только прошлым годам. */
export const journalAt = (utc: string) => {
  const at = new Date(utc.replace(' ', 'T') + 'Z')
  return at.getFullYear() === new Date().getFullYear() ? near.format(at) : changedAt(utc)
}

const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
/** Для уведомлений: сегодня — только время. */
export const momentAt = (utc: string) => {
  const at = new Date(utc.replace(' ', 'T') + 'Z')
  return at.toDateString() === new Date().toDateString() ? clock.format(at) : journalAt(utc)
}

const slot = new Intl.DateTimeFormat('ru', {
  weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
/** Время встречи: местное время ателье без пересчёта. */
export const when = (local: string) => slot.format(new Date(local.replace(' ', 'T')))

const long = new Intl.DateTimeFormat('ru', {
  weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
})
export const whenLong = (local: string) => long.format(new Date(local.replace(' ', 'T')))
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })
const shortDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' })
/** Дата без времени; год — только если он не текущий. */
export const day = (value: string) => {
  const at = new Date(value.slice(0, 10) + 'T00:00:00')
  return (at.getFullYear() === new Date().getFullYear() ? shortDate : date).format(at).replace(' г.', '')
}

const ordinal = ['Первая', 'Вторая', 'Третья', 'Четвёртая', 'Пятая']
export const meetingTitle = (meeting: { n: number | null }) => meeting.n
  ? (ordinal[meeting.n - 1] ?? meeting.n + '-я') + ' примерка' : 'Примерка'

/** Состояние передачи заказа в RetailCRM, только администратору. */
export type CrmState = {
  state: 'sent' | 'waiting' | 'retry' | 'failed' | 'choice' | 'none'
  url: string | null
  error: string | null
  candidates: { id: number; name: string; phones: string[]; email: string | null }[]
}

export const CRM_STATE: Record<CrmState['state'], string> = {
  sent: 'Передан', waiting: 'Ждёт отправки', retry: 'Не отправлен, повторим сами',
  failed: 'Не принят', choice: 'Нужно выбрать клиента', none: 'Не передаётся',
}

/** Письмо о заказе или заявке, только администратору. */
export type Notice = {
  id: number
  title: string
  state: 'sent' | 'sending' | 'pending' | 'failed' | 'skipped'
  to: string | null
  error: string | null
  at: string
}

export const DECISION: Record<string, string> = {
  rework: 'Вернуть в работу', done: 'Всё готово',
  // Итоги до #65, остались в прежних записях.
  again: 'Нужна ещё примерка', finish: 'Можно заканчивать',
}
export const INVOICE: Record<string, string> = { stage1: 'этап 1', stage2: 'этап 2', full: 'весь заказ', rest: 'остаток', delivery: 'доставка' }
export const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

export type Attachment = { name: string; image: boolean; url: string }

/** Заявка или заказ на согласовании: цена и чего ещё не хватает, см. NEED в draft.ts. */
export type Talk = { uuid?: string; price: number | null; deposit: number | null; missing: string[] }

/** Сообщение в «Заметках и фото». uuid — ключ отправки, приходит только автору. */
export type Message = {
  id: number; author: string; mine: boolean; uuid: string | null; created_at: string
  text: string | null; deleted: boolean; files: Attachment[]
}

/** Заказ на рабочем месте. Расчёты, почта, уведомления и CRM приходят только администратору. */
export type Order = {
  id: number
  customer: string
  phone: string
  due: string | null
  garment: string
  service: string
  stage: string
  /** Комментарий мастеру. */
  notes: string | null
  moves: string[]
  /** Почему администратор не может перевести в эту стадию. */
  blocks?: Record<string, string>
  talk?: Talk | null
  /** Работа идёт без предоплаты. */
  unprepaid: boolean
  frozen: boolean
  history: { from_stage: string | null; to_stage: string; revert: boolean; author: string; created_at: string }[]
  meetings: Meeting[]
  can_meet: boolean
  attention: 'reschedule' | 'outcome' | null
  handover: Receipt
  reference: string | null
  attachments: Attachment[]
  cancelled: boolean
  billing?: Billing
  crm?: CrmState
  email?: string | null
  admin_notes?: string | null
  no_telegram?: boolean
  /** Ник без @. */
  telegram?: string | null
  notices?: Notice[]
  /** Правки стоимости: было и стало. */
  price_history?: { price: [number, number]; deposit: [number, number]; author: string; created_at: string }[]
  email_history?: { from: string | null; to: string | null; author: string; created_at: string }[]
}

/** Названия услуг, стадий и состояний с сервера. */
export type Titles = {
  services: Record<string, string>
  stages: Record<string, string>
  /** Прежние стадии, только для истории. */
  pastStages: Record<string, string>
  meetingStatuses: Record<string, string>
  decisions: Record<string, string>
  methods: Record<string, string>
  handoverStates: Record<string, string>
  inboundStates: Record<string, string>
}

export const tel = (phone: string) => 'tel:' + phone.replace(/[^+0-9]/g, '')

export type OrderRequest = {
  id: number
  /** talk — на согласовании. */
  status: 'new' | 'talk' | 'closed'
  created_at: string
  customer: string
  phone: string
  email: string | null
  service: string
  garment: string
  due: string | null
  talk: Talk
  closed_at: string | null
  wishes: string | null
  notes: string | null
  admin_notes: string | null
  reference_url: string | null
  heard_from: string | null
  utm: Record<string, string>
  consent_pd_at: string
  consent_pd_version: string
  consent_marketing_at: string | null
  no_telegram: boolean
  telegram: string | null
  notices: Notice[]
  files: Attachment[]
}
