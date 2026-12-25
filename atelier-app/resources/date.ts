/** Дата в поле: на экране ДД.ММ.ГГГГ при любом языке устройства, в форме и на сервере ГГГГ-ММ-ДД. */
const two = (n: number | string) => String(n).padStart(2, '0')
const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)
const split = (value: string) => value.split('-').map(Number)
const digits = (text: string) => text.replace(/\D/g, '').length

/** Настоящая дата: 31.02 и недописанная не подходят. */
export function isDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = split(value)
  return iso(y, m - 1, d) === value
}
export const showDate = (value: string) => isDate(value) ? value.split('-').reverse().join('.') : value

/** Введённый текст → ГГГГ-ММ-ДД. Если это ещё не дата, возвращает текст как есть. Год из двух цифр — только когда ввод закончен. */
export function readDate(text: string, done = false): string {
  const [, d, m, y] = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/) ?? []
  if (!d || (y.length === 2 && !done)) return text
  const value = [y.length === 2 ? '20' + y : y, two(m), two(d)].join('-')
  return isDate(value) ? value : text
}

export function addDays(value: string, days: number): string {
  const [y, m, d] = split(value)
  return iso(y, m - 1, d + days)
}
/** То же число другого месяца, а если его там нет — последнее. */
export function addMonths(value: string, months: number): string {
  const [y, m, d] = split(value)
  return iso(y, m - 1 + months, Math.min(d, new Date(Date.UTC(y, m + months, 0)).getUTCDate()))
}
/** День недели, понедельник — 0. */
export const weekday = (value: string) => (new Date(value).getUTCDay() + 6) % 7
export const today = () => {
  const now = new Date()
  return iso(now.getFullYear(), now.getMonth(), now.getDate())
}

/**
 * Обработка ввода: точки ставятся сами, вместо них годятся пробел, запятая и дефис, лишняя цифра дату не меняет.
 * Курсор остаётся у той же цифры. Возвращает новый текст.
 */
export function typeDate(input: HTMLInputElement, before: string): string {
  const raw = input.value, caret = input.selectionStart ?? raw.length
  const parts = (isDate(raw.trim()) ? showDate(raw.trim()) : raw).split(/\D+/)
  if (!parts[0]) parts.shift()
  // Лишние цифры дня и месяца переходят в следующую часть, если она пуста.
  for (const i of [0, 1]) if (parts[i]?.length > 2 && !parts[i + 1]) {
    parts[i + 1] = parts[i].slice(2)
    parts[i] = parts[i].slice(0, 2)
  }
  if (parts.length > 3 && !parts[3]) parts.length = 3
  const fits = parts.length <= 3 && parts.every((part, i) => part.length <= (i < 2 ? 2 : 4))
  const text = fits ? parts.join('.') : before
  if (text === raw) return text

  let left = Math.max(0, digits(raw.slice(0, caret)) - Math.max(0, digits(raw) - digits(text)))
  let at = 0
  while (left > 0 && at < text.length) if (/\d/.test(text[at++])) left--
  // Разделитель только что набрали — курсор за ним.
  if (/\D/.test(raw[caret - 1] ?? '0') && text[at] === '.') at++
  input.value = text
  input.setSelectionRange(at, at)
  return text
}
