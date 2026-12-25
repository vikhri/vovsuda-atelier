import { nextTick, ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { editor, flush, lacking, NEED } from './draft'
import { DONE, placeOf, REQUESTS, TALK } from './queue'
import type { Order, OrderRequest, Titles } from './format'

/** Сообщение внизу экрана: что произошло. */
export type Toast = { text: string; note?: string; alert?: boolean }
export const toast = ref<Toast | null>(null)
/** Карточка, которую сейчас переводят: повторное нажатие не отправляется. */
export const moving = ref<string | null>(null)
/** Заказ, для которого спрашиваем цену доставки: без неё последний счёт не выставить. */
export const shipping = ref<Order | null>(null)
/** Заказ, про который спрашиваем, чем он закончился: выдан или отменён. */
export const finishing = ref<Order | null>(null)

type Item = Order | OrderRequest
const isOrder = (item: Item): item is Order => 'moves' in item
const refuse = (text: string) => { toast.value = { text, alert: true } }

/** Действие с доски оставляет на доске, из карточки — в карточке. */
export const onBoard = () => location.pathname.endsWith('/orders')
/** @param said сообщение; заказ в нём — каким он стал, у принятой заявки он новый */
function send(url: string, item: { order?: number; request?: number }, data: Record<string, string>, said: (order?: Order) => Toast, settled?: () => void) {
  if (moving.value) return settled?.()
  const from = item.order ? 'order' + item.order : 'request' + item.request
  moving.value = from
  toast.value = null
  const board = onBoard()
  let answered = false
  router.post(url, { ...data, board }, {
    preserveScroll: true, preserveState: true,
    onSuccess(page) {
      answered = true
      const { orders, requests = [] } = page.props as unknown as { orders: Order[]; requests?: OrderRequest[] }
      const same = !item.order && requests.some(r => r.id === item.request)
      const order = same ? undefined : orders.find(o => o.id === item.order) ?? orders.reduce((a, b) => a.id > b.id ? a : b)
      toast.value = said(order)
      // Карточка переехала в другую колонку: фокус и взгляд идут за ней.
      if (board) requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`[data-card="${order ? 'order' + order.id : from}"]`)
        card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const target = card?.querySelector<HTMLElement>('select') ?? card?.querySelector<HTMLElement>('.bc-title')
        target?.focus({ preventScroll: true })
      })
    },
    onError(errors) {
      answered = true
      refuse(Object.values(errors)[0] || 'Обновите страницу и повторите')
    },
    onFinish(visit) {
      if (!answered && !visit.cancelled && !visit.interrupted) refuse('Не сохранилось. Проверьте связь и повторите')
      moving.value = null
      settled?.()
    },
  })
}

/** Набранное в карточке сохранено, можно переводить. Если нет, фокус встаёт в неверное поле. */
async function saved() {
  if (await flush()) return true
  refuse('Сначала исправьте то, что не сохранилось')
  await nextTick()
  document.querySelector<HTMLElement>('.acard [aria-invalid=true]')?.focus()
  return false
}
/** Без цены и срока в работу не передать: карточка открывается сразу на нужном поле. */
function lacks(item: Item) {
  const field = (editor.value?.missing() ?? item.talk?.missing ?? [])[0]
  if (!field) return false
  refuse(`Укажите ${NEED[field]}, чтобы передать в работу`)
  if (editor.value) editor.value.focus(field)
  else {
    lacking.value = field
    router.visit(`/atelier/${isOrder(item) ? 'orders' : 'requests'}/${item.id}`, { preserveState: true, preserveScroll: true })
  }
  return true
}
const began = (titles: Titles) => (order?: Order): Toast => ({
  text: `${order!.garment}: «${titles.stages[order!.stage] ?? 'Согласование'}»`,
  note: order!.stage === 'ready' ? 'Если в течение 10 минут выбрать другую стадию, клиент не получит письмо о готовности.'
    : order!.billing && ['prepay', 'payment'].includes(order!.stage) ? order!.billing.invoice ? 'Счёт уже у клиента в кабинете, письмо уйдёт через 2 минуты.'
      : order!.email ? undefined : 'Укажите почту клиента: счёт уйдёт сразу после этого.' : undefined,
})

/** «Согласовано, передать в работу»: первую стадию выбирает сервер. */
export async function agree(item: { request?: OrderRequest; order: () => number | null }, titles: Titles) {
  if (moving.value || !await saved()) return
  const order = item.order() ?? undefined
  send(order ? `/atelier/orders/${order}/stage` : `/atelier/requests/${item.request!.id}/status`,
    { order, request: item.request?.id }, { from: TALK, to: 'agreed' }, began(titles))
}

/** Отметка о выдаче или доставке. */
export const mark = (order: Order, name: string) => send(`/atelier/orders/${order.id}/handover`, { order: order.id }, { mark: name },
  now => ({ text: `${order.garment}: ${name === 'send' ? 'передано в доставку' : name === 'issue' ? 'выдано' : 'доставлено'}`,
    note: name === 'send' && now ? 'Заказ встанет в «Завершённые», когда клиент получит изделие.' : undefined }))

/** Перевод заявки или заказа выбором из списка или перетаскиванием. Запреты и их причины задаёт сервер. */
export async function changeStage(item: Item, to: string, titles: Titles, settled?: () => void, delivery?: string) {
  const from = placeOf(item), stop = (text?: string) => { if (text) refuse(text); settled?.() }
  if (to === from || moving.value) return stop()
  if (!await saved()) return stop()

  if (!isOrder(item)) {
    if (from === TALK && titles.stages[to] && lacks(item)) return stop()
    const status = (place: string) => ({ [REQUESTS]: 'new', [DONE]: 'closed' } as Record<string, string>)[place] ?? place
    return send(`/atelier/requests/${item.id}/status`, { request: item.id }, { from: item.status, to: status(to) }, order => order ? began(titles)(order)
      : { text: `Заявка № ${item.id}: ` + (to === DONE ? 'отменена' : to === TALK ? 'на согласовании' : 'снова новая') }, settled)
  }
  if (!item.billing) {
    if (to === DONE) return stop('Выдачу отмечают в карточке заказа, в блоке «Получение»')
    if (!item.moves.includes(to)) return stop('Сейчас в эту стадию перевести нельзя')
  }
  if (to === REQUESTS) return stop('Заказ уже создан, в заявки его не вернуть')
  // Черновик мог измениться после загрузки: в согласовании причину скажет сервер.
  if ((!item.talk || item.cancelled) && item.blocks?.[to]) return stop(item.blocks[to])
  if (to === DONE) {
    if (item.talk) {
      return send(`/atelier/orders/${item.id}/cancel`, { order: item.id }, {}, () => ({ text: `${item.garment || 'Новый заказ'}: заказ отменён` }), settled)
    }
    if (item.handover.state === 'sent') mark(item, 'deliver')
    else finishing.value = item
    return stop()
  }
  if (from === TALK && lacks(item)) return stop()
  if (to === 'payment' && item.handover.method === 'delivery' && delivery === undefined) {
    shipping.value = item
    return stop()
  }
  send(`/atelier/orders/${item.id}/stage`, { order: item.id }, { from, to, ...(delivery === undefined ? {} : { delivery }) }, began(titles), settled)
}
