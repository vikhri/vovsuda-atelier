import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import type { Order, OrderRequest, Titles } from './format'

/** Сообщение внизу экрана: что произошло. */
export type Toast = { text: string; note?: string; alert?: boolean }
export const toast = ref<Toast | null>(null)
/** Карточка, которую сейчас переводят: повторное нажатие не отправляется. */
export const moving = ref<string | null>(null)

/** Действие с доски оставляет на доске, из карточки — в карточке. */
const onBoard = () => location.pathname.endsWith('/orders')
function send(key: string, url: string, data: Record<string, string | number>, done: Toast, settled?: () => void) {
  if (moving.value) return
  moving.value = key
  toast.value = null
  const board = onBoard()
  let answered = false
  router.post(url, { ...data, board }, {
    preserveScroll: true, preserveState: true,
    onSuccess() {
      answered = true
      toast.value = done
      // Карточка переехала в другую колонку: фокус и взгляд идут за ней.
      if (board) requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`[data-card="${key}"]`)
        card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        card?.querySelector<HTMLElement>('select, .bc-title')?.focus({ preventScroll: true })
      })
    },
    onError(errors) {
      answered = true
      toast.value = { text: Object.values(errors)[0] || 'Обновите страницу и повторите', alert: true }
    },
    onFinish(visit) {
      if (!answered && !visit.cancelled && !visit.interrupted) toast.value = { text: 'Не сохранилось. Проверьте связь и повторите', alert: true }
      moving.value = null
      settled?.()
    },
  })
}

/** Куда можно перевести заказ: по правилам или возвратом последнего перевода. Решает сервер. */
export const reaches = (order: Order, to: string) => order.moves.includes(to) || order.undo?.to === to
/** Смена стадии выбором или перетаскиванием. Если по правилам туда не перевести, это возврат последнего перевода. */
export function changeStage(order: Order, to: string, titles: Titles, settled?: () => void) {
  if (!reaches(order, to)) return settled?.()
  const [path, data] = order.moves.includes(to) ? ['stage', { from: order.stage, to }] as const : ['stage/undo', { change: order.undo!.id }] as const
  send('order' + order.id, `/atelier/orders/${order.id}/${path}`, data, {
    text: `${order.garment}: «${titles.stages[to]}»`,
    note: to === 'ready' ? 'Если в течение 10 минут выбрать другую стадию, клиент не получит письмо о готовности.' : undefined,
  }, settled)
}
export const closeRequest = (request: OrderRequest, to: 'new' | 'closed') =>
  send('request' + request.id, `/atelier/requests/${request.id}/status`, { from: request.status, to }, {
    text: to === 'closed' ? `Заявка № ${request.id} закрыта без заказа` : `Заявка № ${request.id} снова новая`,
  })
