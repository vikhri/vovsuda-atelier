import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import type { Order, OrderRequest, Titles } from './format'

/** Сообщение внизу экрана: что произошло. order и to — заказ и стадия, из которой его можно вернуть. */
export type Toast = { text: string; note?: string; order?: number; to?: string; alert?: boolean }
export const toast = ref<Toast | null>(null)
/** Карточка, которую сейчас переводят: повторное нажатие не отправляется. */
export const moving = ref<string | null>(null)

/** Действие с доски оставляет на доске, из карточки — в карточке. */
const onBoard = () => location.pathname.endsWith('/orders')
function send(key: string, url: string, data: Record<string, string | number>, done: Toast) {
  if (moving.value) return
  moving.value = key
  toast.value = null
  const board = onBoard()
  router.post(url, { ...data, board }, {
    preserveScroll: true, preserveState: true,
    onSuccess() {
      toast.value = done
      // Карточка переехала в другую колонку: фокус и взгляд идут за ней.
      if (board) requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`[data-card="${key}"]`)
        card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        card?.querySelector<HTMLElement>('.bc-title')?.focus({ preventScroll: true })
      })
    },
    onError(errors) { toast.value = { text: Object.values(errors)[0] || 'Обновите страницу и повторите', alert: true } },
    onFinish() { moving.value = null },
  })
}

export function moveStage(order: Order, to: string, titles: Titles) {
  send('order' + order.id, `/atelier/orders/${order.id}/stage`, { from: order.stage, to }, {
    text: `${order.garment}: «${titles.stages[to]}»`, order: order.id, to,
    note: to === 'ready' ? 'Если вернуть в течение 10 минут, клиент не получит письмо о готовности.' : undefined,
  })
}
export function undoStage(order: Order, titles: Titles) {
  if (!order.undo) return
  send('order' + order.id, `/atelier/orders/${order.id}/stage/undo`, { change: order.undo.id }, {
    text: `${order.garment}: снова «${titles.stages[order.undo.to]}»`,
  })
}
export const closeRequest = (request: OrderRequest, to: 'new' | 'closed') =>
  send('request' + request.id, `/atelier/requests/${request.id}/status`, { from: request.status, to }, {
    text: to === 'closed' ? `Заявка № ${request.id} закрыта без заказа` : `Заявка № ${request.id} снова новая`,
  })
