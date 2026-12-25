import { ref, shallowRef } from 'vue'
import axios from 'axios'
import { router } from '@inertiajs/vue3'
import { ring } from './sound'

/** Событие для сотрудника. Кому что положено, решает сервер: app/Bell.php. */
export type BellEvent = { id: number; text: string; fresh: boolean; at: string; garment: string | null; customer: string | null; url: string }

const EVERY = 20_000
export const events = ref<BellEvent[]>([])
export const unread = ref(0)
/** Новые строки открытого списка: на сервере они уже прочитаны, а отметка остаётся, пока список не закроют. */
export const lit = ref(new Set<number>())
/** Ответ на каждую проверку: пришло ли новое, номер последнего события и сколько заказов видит сотрудник. */
export const beat = shallowRef<{ news: boolean; newest: number; orders: number } | null>(null)
/** Спросить, можно ли уйти из открытой карточки. false — в ней осталось несохранённое. */
export const leaving = shallowRef<(() => Promise<boolean>) | null>(null)
/** В открытой карточке есть набранное: страницу без спроса не меняем. */
export const holding = shallowRef<(() => boolean) | null>(null)

/** События, о которых страница уже знает; null — ещё не спрашивала, и о прежних не сигналим. */
let known: Set<number> | null = null
let opened = false
let timer = 0
/** Меняется при выходе: ответ на прежний запрос уже чужой. */
let turn = 0
let last: Promise<void> = Promise.resolve()

async function load() {
  const mine = turn, read = opened && document.visibilityState === 'visible'
  try {
    const { data } = await axios<{ events: BellEvent[]; unread: number; orders: number }>(
      { url: '/atelier/bell' + (read ? '/seen' : ''), method: read ? 'post' : 'get', timeout: 15_000 })
    if (mine !== turn) return
    const came = known ? data.events.filter(e => !known!.has(e.id)) : []
    known = new Set([...known ?? [], ...data.events.map(e => e.id)])
    events.value = data.events
    unread.value = data.unread
    if (opened) data.events.forEach(e => { if (e.fresh) lit.value.add(e.id) })
    const loud = came.find(e => e.fresh)
    if (loud) ring(loud.id)
    beat.value = { news: came.length > 0, newest: data.events[0]?.id ?? 0, orders: data.orders }
  } catch (e) {
    // Вход закончился, например компьютер спал: вместо устаревшей доски — экран входа. Связь пропала — спросим в следующий раз.
    if (mine === turn && axios.isAxiosError(e) && e.response?.status === 401 && !holding.value?.()) router.visit(location.pathname)
  }
}
/** Проверки идут по одной: открытый список отмечает прочитанное после той, что уже идёт. */
const check = () => last = last.then(load)

/** Список открыли или закрыли. */
export function look(now: boolean) {
  opened = now
  lit.value = new Set()
  if (now) check()
}
const back = () => { if (document.visibilityState === 'visible') check() }
/** Спрашиваем и в скрытой вкладке: звук нужен именно там. */
export function start() {
  check()
  timer = window.setInterval(check, EVERY)
  document.addEventListener('visibilitychange', back)
}
export function stop() {
  opened = false
  clearInterval(timer)
  document.removeEventListener('visibilitychange', back)
}
/** Сотрудник вышел: следующему в этой вкладке его событий не показываем. */
export function forget() {
  turn++
  known = null
  events.value = []
  unread.value = 0
  beat.value = null
}
