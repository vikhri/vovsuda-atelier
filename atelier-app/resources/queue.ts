import { computed, ref } from 'vue'
import type { IconName } from './Icon.vue'
import { type Order, type OrderRequest, type Titles } from './format'
import { problems, step } from './step'

/** Колонка доски: стадия заказа, заявки и согласование до него, завершённые после. Цвет каждой — в atelier.css, [data-place]. */
export type Place = string
export const REQUESTS = 'requests', TALK = 'talk', DONE = 'done'
export const TALKS: Record<string, string> = { [REQUESTS]: 'Заявки', [TALK]: 'Согласование' }
export const requestPlace = (request: OrderRequest): Place => request.status === 'talk' ? TALK : REQUESTS
export const placeOf = (order: Order): Place =>
  order.cancelled || ['issued', 'delivered'].includes(order.handover.state ?? '') ? DONE : order.stage
export const orderTag = (order: Order, titles: Titles) => order.cancelled ? 'Отменён'
  : order.handover.state ? titles.handoverStates[order.handover.state] : titles.stages[order.stage] ?? order.stage

export type Tone = '' | 'soon' | 'late'
export type Card = {
  key: string; url: string; place: Place; title: string; who: string; no: string
  due: string; tone: Tone; status: { text: string; icon: IconName; alert: boolean } | null
  /** Работа идёт без предоплаты: видно вместе с главным статусом. */
  unprepaid: boolean
  /** Закрытая заявка: стоит после новых и спрятана за кнопкой. */
  old: boolean; order?: Order; request?: OrderRequest; search: string
}

const short = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' })
const full = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' })
/** Год нужен только далёким датам. */
const date = (at: Date) => (Math.abs(at.getTime() - Date.now()) < 200 * 864e5 ? short : full).format(at).replace(' г.', '')
const local = (value: string) => new Date(value.slice(0, 10) + 'T00:00:00')
const utc = (value: string) => new Date(value.replace(' ', 'T') + 'Z')

/** Срок: близкий и прошедший выделяем, пока работа не закончена. */
export function dueOf(order: Order): { due: string; tone: Tone } {
  const at = local(order.due), days = Math.round((at.getTime() - new Date().setHours(0, 0, 0, 0)) / 864e5)
  if (order.frozen || ['ready', 'payment'].includes(order.stage)) return { due: 'Срок ' + date(at), tone: '' }
  if (days < 0) return { due: 'Срок прошёл ' + date(at), tone: 'late' }
  return { due: days === 0 ? 'Срок сегодня' : days === 1 ? 'Срок завтра' : 'Срок ' + date(at), tone: days < 4 ? 'soon' : '' }
}
const closedAt = (order: Order) => order.handover.history.filter(h => h.field === 'handover_state').at(-1)?.created_at
  ?? order.billing?.cancel?.created_at ?? null

export function cards(orders: Order[], requests: OrderRequest[], titles: Titles): Card[] {
  const fromRequests = requests.map((r): Card => {
    const talk = r.status === 'talk', note = r.admin_notes?.trim().split('\n')[0], failed = r.notices.some(n => n.state === 'failed')
    return {
      key: 'request' + r.id, url: '/atelier/requests/' + r.id, place: requestPlace(r), title: r.garment, who: r.customer, no: '№ ' + r.id,
      due: r.desired_date ? 'Нужно к ' + date(local(r.desired_date)) : 'Срок не указан', tone: '', old: r.status === 'closed', unprepaid: false, request: r,
      status: failed ? { text: 'Письмо не отправлено', icon: 'alert', alert: true }
        : talk ? { text: !note ? 'Согласовать детали' : note.length > 80 ? note.slice(0, 80) + '…' : note, icon: 'chat', alert: false }
          : r.status === 'new' ? { text: 'Позвонить и согласовать', icon: 'phone', alert: false } : null,
      search: [r.id, r.customer, r.garment, r.phone, titles.services[r.service]].join(' '),
    }
  })
  const fromOrders = orders.map((o): Card => {
    const now = step(o, titles), wrong = problems(o)[0], place = placeOf(o), closed = closedAt(o)
    const status = !now.alert && wrong ? { text: wrong.text, icon: 'alert' as const, alert: true }
      : now.short ? { text: now.short, icon: now.icon, alert: now.alert } : null
    return {
      key: 'order' + o.id, url: '/atelier/orders/' + o.id, place, title: o.garment, who: o.customer, no: '№ ' + o.id,
      ...(place === DONE ? { due: closed ? 'Закрыт ' + date(utc(closed)) : '', tone: '' as const } : dueOf(o)), status, unprepaid: o.unprepaid, old: false, order: o,
      search: [o.id, o.customer, o.garment, o.phone, orderTag(o, titles), titles.services[o.service], status?.text].join(' '),
    }
  })
  // Порядок сервера сохраняется, сверху — то, что ждёт сотрудника. Завершённые: последние первыми.
  const at = new Map(orders.map(o => ['order' + o.id, closedAt(o) ?? '']))
  return [...fromRequests, ...fromOrders].sort((a, b) => Number(!a.status?.alert) - Number(!b.status?.alert) || Number(a.old) - Number(b.old)
    || (a.place === DONE && b.place === DONE ? at.get(b.key)!.localeCompare(at.get(a.key)!) : 0))
}

/** Фильтр и поиск переживают переход из карточки к заказам и обратно. */
const place = ref<Place | null>(null)
const query = ref('')
export function useDesk(all: () => Card[], titles: () => Titles, admin: () => boolean) {
  const found = computed(() => {
    const text = query.value.trim().toLowerCase()
    const digits = text.replace(/\D/g, '')
    return all().filter(card => card.search.toLowerCase().includes(text)
      || (digits.length > 2 && !/[a-zа-яё]/.test(text) && card.search.replace(/\D/g, '').includes(digits)))
  })
  const columns = computed(() => [...(admin() ? Object.entries(TALKS) : []), ...Object.entries(titles().stages), [DONE, 'Завершённые']]
    .map(([key, title]) => {
      const own = found.value.filter(card => card.place === key)
      return { key, title, cards: own, count: own.filter(card => !card.old).length }
    }))
  const current = computed(() => columns.value.find(c => c.key === place.value) ?? null)
  /** Всё, что в работе. Завершённое сюда не входит: его показывают своя стадия и поиск. */
  const active = computed(() => columns.value.reduce((sum, c) => sum + (c.key === DONE ? 0 : c.count), 0))
  return { place, query, found, columns, current, active }
}
export type Column = ReturnType<typeof useDesk>['columns']['value'][number]
