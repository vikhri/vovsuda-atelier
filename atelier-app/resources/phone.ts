/** Готовый номер в заявке. То же правило на сервере: RequestController::PHONE. */
export const PHONE_RULE = /^\+7 \d{3} \d{3}-\d{2}-\d{2}$/

const digits = (text: string) => text.replace(/\D/g, '')

/**
 * Приводит набранное к виду +7 900 000-00-00, неполный номер — к его началу.
 * Российский номер распознаём с +7, 7, 8 и без кода. Остальное (другая страна, лишние цифры) оставляем как ввели:
 * обрезать нельзя, получился бы правдоподобный чужой номер.
 */
export function formatPhone(text: string): string {
  const clean = text.replace(/[^\d+]/g, '')
  let rest: string
  if (clean.includes('+7')) rest = digits(clean.replaceAll('+7', ''))
  else if (/^(\+89|[78])/.test(clean)) rest = clean.replace(/^\+?\d/, '')
  else if (clean.startsWith('+')) return text
  else rest = clean
  // Вставка номера с кодом после уже набранного +7.
  if (/^[78]\d{10}$/.test(rest)) rest = rest.slice(1)
  if (rest.length > 10 || rest.includes('+')) return text
  if (!clean) return ''
  return '+7' + [...rest].map((digit, i) => (i === 0 || i === 3 ? ' ' : i === 6 || i === 8 ? '-' : '') + digit).join('')
}

/** Обработка ввода в поле: форматирует номер и оставляет курсор у той же цифры. Возвращает новое значение. */
export function typePhone(input: HTMLInputElement, before: string, action = ''): string {
  const text = input.value
  const caret = input.selectionStart ?? text.length
  let value = formatPhone(text)
  // Номер уже полный: лишний набранный знак его не меняет.
  if (PHONE_RULE.test(before) && text.slice(0, Math.max(caret - 1, 0)) + text.slice(caret) === before) value = before
  // Стёрли код страны — поле снова пустое.
  if (text === '+' && before === '+7') value = ''
  if (value === text) return value

  // Цифры справа от курсора форматирование не меняет, по ним и находим его место.
  const right = digits(text.slice(caret).replaceAll('+7', '')).length
  let at = value.length
  for (let left = right; left > 0; at--) if (/\d/.test(value[at - 1])) left--
  // Перед разделителем, а после Delete — за ним: иначе повторное нажатие стирало бы только разделитель.
  if (action !== 'deleteContentForward') while (at > 0 && /[ -]/.test(value[at - 1])) at--
  input.value = value
  input.setSelectionRange(at, at)
  return value
}
