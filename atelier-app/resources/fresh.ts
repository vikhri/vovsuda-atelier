import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import axios from 'axios'
import { router } from '@inertiajs/vue3'
import { beat } from './bell'
import { toast } from './move'
import type { Order, OrderRequest } from './format'

type Desk = { event: number; orders: Order[]; requests?: OrderRequest[]; card: { kind: 'order' | 'request' | 'new'; id: number | null } | null }

/**
 * Доска обновляет себя сама, когда у сотрудника появилось событие новее неё или изменилось число заказов.
 * Пока человек занят, новое ждёт: данные меняются, только когда это ничему не помешает.
 *
 * @param busy идёт перенос, перевод или набор текста, открыто окно или список
 */
export function useFresh(desk: () => Desk, busy: () => boolean) {
  let due = false, loading = false, visiting = false, wait = 0
  /** Меняется с каждым переходом и действием: доска, запрошенная до них, уже устарела. */
  let turn = 0

  async function run() {
    if (!due || loading || visiting || Date.now() < wait || busy()) return
    due = false
    loading = true
    const mine = turn
    try {
      const { data } = await axios.get('/atelier/orders/fresh', { headers: { 'X-Inertia': 'true' }, timeout: 15_000 })
      if (mine === turn && !busy()) show(data.props)
      else due = true
    } catch {
      due = true
      wait = Date.now() + 20_000
    }
    loading = false
  }

  function show(now: Desk) {
    const { card } = desk(), keep = { preserveState: true, preserveScroll: true }
    if (card?.kind === 'order' && !now.orders.some(o => o.id === card.id)) {
      toast.value = { text: 'Заказ больше недоступен', alert: true }
      return router.visit('/atelier/orders', keep)
    }
    // Заявку приняли, и у неё теперь заказ, или она давно закрыта: что открыть, знает сервер.
    if (card?.kind === 'request' && !now.requests?.some(r => r.id === card.id)) {
      return router.visit('/atelier/requests/' + card.id, { ...keep, replace: true })
    }
    // Карточка с фокусом могла переехать в другую колонку: фокус идёт за ней.
    const key = document.activeElement?.closest('[data-card]')?.getAttribute('data-card')
    router.replace({ ...keep, props: (old: object) => ({ ...now, card: (old as Desk).card, errors: (old as { errors?: object }).errors ?? {} }) as never, async onFinish() {
      await nextTick()
      if (key && !document.activeElement?.closest('[data-card]')) {
        document.querySelector<HTMLElement>(`[data-card="${key}"] .bc-title`)?.focus({ preventScroll: true })
      }
    } })
  }

  watch(beat, now => {
    if (now && (now.newest > desk().event || now.orders !== desk().orders.length)) due = true
    run()
  })
  const offs = [
    router.on('start', () => { visiting = true; turn++ }),
    router.on('finish', () => { visiting = false; turn++ }),
  ]
  /** «Назад» в браузере показывает доску такой, какой она была тогда. */
  const returned = () => { due = true }
  let timer = 0
  onMounted(() => { timer = window.setInterval(run, 1000); addEventListener('popstate', returned) })
  onBeforeUnmount(() => { clearInterval(timer); removeEventListener('popstate', returned); offs.forEach(off => off()) })
}
