import { ref } from 'vue'

const media = matchMedia('(min-width:821px)')
/** Широкий экран: доска и карточка поверх неё. На узком — список и карточка отдельным экраном. */
export const wide = ref(media.matches)
media.addEventListener('change', () => { wide.value = media.matches })

/** Какой-то список сейчас раскрыт. Старые браузеры не знают :open, тогда считаем закрытым. */
export const picking = () => { try { return !!document.querySelector('select:open') } catch { return false } }
/**
 * На Windows стрелка или буква в закрытом списке сразу меняет значение. Здесь выбор тут же уходит на сервер,
 * поэтому клавиша только раскрывает список, а выбирают уже в нём. Внутри выбор подтверждает Enter или клик: в Chrome
 * это даёт appearance:base-select в atelier.css, без него Escape после стрелки тоже засчитывался бы как выбор.
 */
export function openPicker(event: KeyboardEvent) {
  const select = event.currentTarget as HTMLSelectElement
  if (event.ctrlKey || event.metaKey || event.altKey || picking()) return
  if (event.key.length > 1 && !/^(Arrow|Page|Home$|End$|Enter$)/.test(event.key)) return
  if (!('showPicker' in select)) return
  event.preventDefault()
  select.showPicker()
}
