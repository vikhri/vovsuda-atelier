import { computed, ref } from 'vue'
import { meetingTitle, when, type Order, type OrderRequest, type Titles } from './format'

/** Разделы очереди. «Выдача» — готовое и отправленное, «Выданные» — всё, что закончено, включая отменённое. */
export const TABS = { requests: 'Заявки', work: 'В работе', ready: 'Выдача', done: 'Выданные' }
export type Tab = keyof typeof TABS
export const tabOf = (order: Order): Tab => order.cancelled || ['issued', 'delivered'].includes(order.handover.state ?? '') ? 'done'
  : order.stage === 'ready' || order.handover.state === 'sent' ? 'ready' : 'work'

export type Row = {
  key: string; url: string; tab: Tab; who: string; item: string; tag: string; light: boolean; due: string
  alerts: string[]; info: string; search: string
}

const short = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' })
const full = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' })
const date = (value: string) => {
  const at = new Date(value.slice(0, 10) + 'T00:00:00')
  // Год нужен только далёким датам.
  return (Math.abs(at.getTime() - Date.now()) < 200 * 864e5 ? short : full).format(at).replace(' г.', '')
}

/** То, что не сдвинется без сотрудника. */
function alerts(order: Order, titles: Titles) {
  const list: string[] = []
  const asked = order.meetings.find(m => m.status === 'reschedule')
  if (order.attention === 'reschedule' && asked) list.push(`${meetingTitle(asked)} · ${when(asked.starts_at)} · ${titles.meetingStatuses.reschedule}`)
  if (order.attention === 'outcome') list.push('Записать итог примерки')
  return [...list, ...problems(order)]
}
/** Деньги, письма и CRM: что не прошло или ждёт решения администратора. */
export function problems(order: Order) {
  const list: string[] = []
  if (order.billing?.refunds.some(r => r.state === 'failed')) list.push('Возврат не прошёл')
  if (order.billing?.receipts.some(r => r.state === 'failed')) list.push('Чек не прошёл')
  if (order.cancelled && order.billing?.refundable && !order.billing.refunds.length) list.push('Решить о возврате денег')
  if (order.crm?.state === 'choice') list.push('RetailCRM: выбрать клиента')
  if (order.crm?.state === 'failed') list.push('Не передан в RetailCRM')
  if (order.notices?.some(n => n.state === 'failed')) list.push('Письмо не отправлено')
  return list
}
function info(order: Order, titles: Titles) {
  if (order.cancelled || order.attention) return ''
  if (order.handover.state) return ''
  if (order.handover.awaiting_payment) return 'Ждём оплату'
  const open = order.meetings.find(m => ['proposed', 'confirmed'].includes(m.status))
  if (open) return `${meetingTitle(open)} · ${when(open.starts_at)} · ${titles.meetingStatuses[open.status]}`
  return order.handover.inbound === 'waiting' ? titles.inboundStates.waiting : ''
}
export const orderTag = (order: Order, titles: Titles) => order.cancelled ? 'Отменён'
  : order.handover.state ? titles.handoverStates[order.handover.state] : titles.stages[order.stage] ?? order.stage

export function rows(orders: Order[], requests: OrderRequest[], titles: Titles): Row[] {
  const fromRequests = requests.map((r): Row => ({
    key: 'request' + r.id, url: '/atelier/requests/' + r.id, tab: 'requests', who: r.customer, item: `${r.garment} · заявка № ${r.id}`,
    tag: r.status === 'new' ? 'Новая' : 'Закрыта', light: r.status !== 'new',
    due: r.desired_date ? 'нужно к ' + date(r.desired_date) : 'без даты',
    alerts: r.notices.some(n => n.state === 'failed') ? ['Письмо не отправлено'] : [],
    info: r.status === 'new' ? 'Позвонить и согласовать заказ' : '',
    search: [r.id, r.customer, r.garment, r.phone, titles.services[r.service]].join(' '),
  }))
  const fromOrders = orders.map((o): Row => {
    const row = { alerts: alerts(o, titles), info: info(o, titles), tag: orderTag(o, titles) }
    return {
      ...row, key: 'order' + o.id, url: '/atelier/orders/' + o.id, tab: tabOf(o), who: o.customer, item: `${o.garment} · № ${o.id}`,
      light: o.frozen, due: 'выдача ' + date(o.due),
      search: [o.id, o.customer, o.garment, o.phone, row.tag, titles.services[o.service], row.info, ...row.alerts].join(' '),
    }
  })
  // Порядок сервера сохраняется, сверху — то, что ждёт сотрудника. Закрытые заявки стоят после новых.
  return [...fromRequests, ...fromOrders].sort((a, b) => Number(!a.alerts.length) - Number(!b.alerts.length)
    || Number(a.tab === 'requests' && a.light) - Number(b.tab === 'requests' && b.light))
}

/** Раздел и поиск переживают переход из карточки в очередь и обратно. */
const tab = ref<Tab | null>(null)
const query = ref('')
export function useQueue(all: () => Row[], admin: () => boolean) {
  const found = computed(() => {
    const text = query.value.trim().toLowerCase()
    const digits = text.replace(/\D/g, '')
    return all().filter(row => row.search.toLowerCase().includes(text)
      || (digits.length > 2 && !/[a-zа-яё]/.test(text) && row.search.replace(/\D/g, '').includes(digits)))
  })
  const tabs = computed(() => (Object.keys(TABS) as Tab[]).filter(key => admin() || key !== 'requests').map(key => {
    const own = found.value.filter(row => row.tab === key)
    return { key, title: TABS[key], count: own.filter(row => key !== 'requests' || !row.light).length, alert: own.some(row => row.alerts.length) }
  }))
  const current = computed(() => tabs.value.find(t => t.key === tab.value)?.key
    ?? (all().some(row => row.tab === 'requests' && !row.light) ? 'requests' : 'work'))
  return { tab, query, tabs, current, shown: computed(() => found.value.filter(row => row.tab === current.value)) }
}
