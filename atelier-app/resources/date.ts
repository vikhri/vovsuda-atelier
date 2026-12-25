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

/** Время примерки: ЧЧ:ММ. */
export const isTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
/** Введённый текст → ЧЧ:ММ, а если это ещё не время — текст как есть. Одни часы — только когда ввод закончен: 15 → 15:00. */
export function readTime(text: string, done = false): string {
  const [, h, m] = text.match(/^(\d{1,2}):(\d{2})$/) ?? (done ? text.match(/^(\d{1,2}):?()$/) : null) ?? []
  const value = h ? two(h) + ':' + (m || '00') : text
  return isTime(value) ? value : text
}
/** Дата и время вместе, как их отдаёт WhenField. */
export function isWhen(value: string): boolean {
  const [date, time = ''] = value.split('T')
  return isDate(date) && isTime(time)
}

/**
 * Обработка ввода: разделители ставятся сами, вместо них годятся пробел, запятая и дефис, лишняя цифра значение не меняет.
 * Курсор остаётся у той же цифры. Возвращает новый текст.
 *
 * @param source введённое, если его уже поправили
 * @param sizes сколько цифр в каждой части
 */
function typeParts(input: HTMLInputElement, before: string, source: string, sizes: number[], mark: string): string {
  const raw = input.value, caret = input.selectionStart ?? raw.length, last = sizes.length - 1
  const parts = source.split(/\D+/)
  if (!parts[0]) parts.shift()
  // Лишние цифры переходят в следующую часть, если она пуста.
  for (let i = 0; i < last; i++) if (parts[i]?.length > sizes[i] && !parts[i + 1]) {
    parts[i + 1] = parts[i].slice(sizes[i])
    parts[i] = parts[i].slice(0, sizes[i])
  }
  if (parts.length > sizes.length && !parts[sizes.length]) parts.length = sizes.length
  const fits = parts.length <= sizes.length && parts.every((part, i) => part.length <= sizes[i])
  const text = fits ? parts.join(mark) : before
  if (text === raw) return text

  let left = Math.max(0, digits(raw.slice(0, caret)) - Math.max(0, digits(raw) - digits(text)))
  let at = 0
  while (left > 0 && at < text.length) if (/\d/.test(text[at++])) left--
  // Разделитель только что набрали — курсор за ним.
  if (/\D/.test(raw[caret - 1] ?? '0') && text[at] === mark) at++
  input.value = text
  input.setSelectionRange(at, at)
  return text
}
export function typeDate(input: HTMLInputElement, before: string): string {
  const raw = input.value.trim()
  return typeParts(input, before, isDate(raw) ? showDate(raw) : input.value, [2, 2, 4], '.')
}
/** Часа больше 23 нет, поэтому 930 — это 9:30. */
export const typeTime = (input: HTMLInputElement, before: string) =>
  typeParts(input, before, input.value.replace(/^\s*([3-9](?=\d)|2(?=[4-9]))/, '$1:'), [2, 2], ':')
