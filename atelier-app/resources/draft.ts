import { reactive, ref, type Ref } from 'vue'
import axios from 'axios'

/** Чего может не хватать, чтобы передать заказ в работу. Тот же список и порядок — в app/Talk.php. */
export const NEED: Record<string, string> = {
  service: 'услугу', garment: 'изделие', due: 'срок', customer: 'имя клиента', phone: 'телефон', price: 'стоимость',
}
/** Открытая карточка согласования: чего в ней не хватает прямо сейчас и как встать в поле. */
export const editor = ref<{ missing: () => string[]; focus: (field: string) => void } | null>(null)
/** Поле, в которое встанет карточка, когда откроется: заказ перетащили без стоимости. */
export const lacking = ref('')

type Saver = { save: () => Promise<boolean>; dirty: () => boolean }
const savers = new Set<Saver>()
/** Набранное ещё не сохранилось. */
export const drafting = () => [...savers].some(saver => saver.dirty())
/** Дописать всё, что набрано в карточке. false — что-то не сохранилось, ошибка показана у поля. */
export async function flush() {
  let ok = true
  for (const saver of [...savers]) ok = await saver.save() && ok
  return ok
}
addEventListener('beforeunload', event => { if (drafting()) event.preventDefault() })

/** Запросы идут по одному: первый создаёт новый заказ, остальные пишут уже в него. */
let last: Promise<unknown> = Promise.resolve()

/**
 * Поля, которые сохраняются сами: после паузы в наборе, при выходе из поля и перед любым переводом.
 *
 * @param url куда отправлять изменённые поля, extra — что добавить к ним
 * @param saved ответ сервера
 */
export function useDraft<T extends Record<string, string | boolean>>(form: T, url: () => string, extra: () => object, saved?: (answer: { id?: number | null }) => void) {
  /** Неверные значения: ошибка видна, пока поле не поправили. */
  const bad: Record<string, unknown> = {}
  const kept: Record<string, unknown> = { ...form }
  const errors = reactive<Record<string, string>>({})
  /** Не дошло до сервера: связь или заказ уже изменён другим. */
  const failed = ref('')
  const state: Ref<'' | 'saving' | 'saved'> = ref('')
  let timer = 0
  const changed = () => Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== kept[key]))

  async function send(quiet: boolean) {
    const data = changed()
    if (!Object.keys(data).length) return !failed.value
    state.value = 'saving'
    try {
      const answer = (await axios.post(url(), { ...extra(), ...data })).data || {}
      const wrong: Record<string, string> = answer.errors ?? {}
      for (const key in data) {
        if (!wrong[key]) {
          kept[key] = data[key]
          delete errors[key]
        } else if (!quiet) {
          errors[key] = wrong[key]
          bad[key] = data[key]
        }
      }
      failed.value = ''
      state.value = Object.keys(wrong).length ? '' : 'saved'
      saved?.(answer)
      return !Object.keys(wrong).length
    } catch (error) {
      const said = axios.isAxiosError(error) && error.response?.status === 422 ? Object.values(error.response.data.errors ?? {})[0] : null
      failed.value = said ? String(said) : 'Не сохранилось. Проверьте связь'
      state.value = ''
      return false
    }
  }
  /** quiet — человек ещё печатает: недописанное не считаем ошибкой. */
  function save(quiet = false): Promise<boolean> {
    clearTimeout(timer)
    const next = last.then(() => send(quiet))
    last = next
    return next
  }
  function typed() {
    for (const key in errors) if (form[key] !== bad[key]) delete errors[key]
    clearTimeout(timer)
    timer = window.setTimeout(() => save(true), 1200)
  }
  const saver: Saver = { save: () => save(), dirty: () => Object.keys(changed()).length > 0 }
  savers.add(saver)
  /** Карточку закрыли: дописываем и забываем о ней. */
  const stop = () => {
    clearTimeout(timer)
    if (saver.dirty()) save()
    savers.delete(saver)
  }
  return { errors, failed, state, save, typed, stop }
}
