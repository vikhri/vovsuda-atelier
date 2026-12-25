<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { addDays, addMonths, isDate, readDate, showDate, today, typeDate, weekday } from './date'
import { place } from './place'
/**
 * Поле даты вместо input type="date": у того язык и ширину задают браузер и телефон.
 * В модели ГГГГ-ММ-ДД, а пока дата не дописана — введённый текст: перед отправкой проверьте isDate.
 */
const model = defineModel<string>({ required: true })
const props = defineProps<{ id: string; min?: string; invalid?: boolean; describedby?: string }>()
/** Ввод закончен: ушли из поля или выбрали день. */
const emit = defineEmits<{ done: [] }>()

const text = ref(showDate(model.value))
watch(model, value => { if (value !== readDate(text.value)) text.value = showDate(value) })
function type(event: Event) {
  text.value = typeDate(event.target as HTMLInputElement, text.value)
  model.value = readDate(text.value)
}
async function finish() {
  model.value = readDate(text.value, true)
  text.value = showDate(model.value)
  await nextTick()
  emit('done')
}

const open = ref(false)
const box = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const spot = ref<Record<string, string>>({})
/** День, на котором стоит фокус. Календарь показывает его месяц. */
const at = ref(today())
const now = ref(today())
const clamp = (day: string) => props.min && day < props.min ? props.min : day
const first = computed(() => at.value.slice(0, 8) + '01')
const oldest = computed(() => !!props.min && first.value <= props.min)
/** Шесть недель, чтобы высота не менялась от месяца к месяцу. Дни соседних месяцев пустые. */
const weeks = computed(() => Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, i) => {
  const day = addDays(first.value, week * 7 + i - weekday(first.value))
  return day.slice(0, 7) === first.value.slice(0, 7) ? day : null
})))
const WEEK = [['пн', 'понедельник'], ['вт', 'вторник'], ['ср', 'среда'], ['чт', 'четверг'], ['пт', 'пятница'], ['сб', 'суббота'], ['вс', 'воскресенье']]
const monthName = new Intl.DateTimeFormat('ru', { month: 'long', timeZone: 'UTC' })
const dayName = new Intl.DateTimeFormat('ru', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const title = computed(() => monthName.format(new Date(at.value)) + ' ' + at.value.slice(0, 4))

const settle = () => { if (box.value && panel.value) spot.value = place(box.value, panel.value) }
async function focus(day: string) {
  at.value = clamp(day)
  await nextTick()
  panel.value?.querySelector<HTMLElement>(`[data-day="${at.value}"]`)?.focus({ preventScroll: true })
}
async function show() {
  now.value = today()
  at.value = clamp(isDate(model.value) ? model.value : now.value)
  open.value = true
  await nextTick()
  settle()
  addEventListener('resize', settle)
  focus(at.value)
}
function close() {
  open.value = false
  removeEventListener('resize', settle)
  trigger.value?.focus({ preventScroll: true })
}
onBeforeUnmount(() => removeEventListener('resize', settle))
async function pick(day: string) {
  model.value = day
  text.value = showDate(day)
  close()
  await nextTick()
  // Выбор в календаре — тоже ввод: карточка сотрудника не закроется без вопроса.
  box.value?.querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }))
  emit('done')
}
function month(step: number) {
  if (step > 0 || !oldest.value) at.value = clamp(addMonths(at.value, step))
}
function key(event: KeyboardEvent) {
  const day = (event.target as HTMLElement).dataset.day
  if (event.key === 'Escape') close()
  else if (event.key === 'Tab') {
    // Фокус ходит по кругу внутри календаря.
    const all = [...panel.value!.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')]
    all.at((all.indexOf(event.target as HTMLElement) + (event.shiftKey ? -1 : 1)) % all.length)!.focus()
  } else if (day) {
    const to = {
      ArrowLeft: () => addDays(day, -1), ArrowRight: () => addDays(day, 1), ArrowUp: () => addDays(day, -7), ArrowDown: () => addDays(day, 7),
      Home: () => addDays(day, -weekday(day)), End: () => addDays(day, 6 - weekday(day)),
      PageUp: () => addMonths(day, -1), PageDown: () => addMonths(day, 1),
    }[event.key]
    if (!to) return
    focus(to())
  } else return
  event.preventDefault()
  event.stopPropagation()
}
</script>

<template>
  <div ref="box" class="date">
    <input :id="id" :value="text" class="input" type="text" inputmode="numeric" autocomplete="off" placeholder="ДД.ММ.ГГГГ"
      :aria-invalid="invalid" :aria-describedby="describedby" @input="type" @blur="finish" @keydown.enter="finish">
    <button ref="trigger" type="button" aria-label="Выбрать дату в календаре" title="Календарь" aria-haspopup="dialog" :aria-expanded="open" @click="show"><Icon name="cal" /></button>
    <Teleport to="body">
      <div v-if="open" class="menu-layer" @keydown="key">
        <div class="menu-back" @click="close"></div>
        <div ref="panel" class="menu cal" role="dialog" aria-modal="true" aria-label="Выбор даты" :style="spot">
          <div class="cal-head">
            <button type="button" aria-label="Предыдущий месяц" :aria-disabled="oldest" @click="month(-1)"><Icon name="down" /></button>
            <b aria-live="polite">{{ title }}</b>
            <button type="button" aria-label="Следующий месяц" @click="month(1)"><Icon name="down" /></button>
          </div>
          <div role="grid" :aria-label="title">
            <div class="cal-row" role="row"><span v-for="[short, full] in WEEK" :key="short" role="columnheader" :aria-label="full">{{ short }}</span></div>
            <div v-for="(week, index) in weeks" :key="index" class="cal-row" role="row">
              <span v-for="(day, i) in week" :key="i" role="gridcell" :aria-selected="day ? day === model : undefined">
                <button v-if="day" type="button" :data-day="day" :disabled="!!min && day < min" :tabindex="day === at ? 0 : -1"
                  :aria-label="dayName.format(new Date(day))" :aria-current="day === now ? 'date' : undefined" @click="pick(day)">{{ Number(day.slice(8)) }}</button>
              </span>
            </div>
          </div>
          <div class="cal-foot">
            <button v-if="model" type="button" @click="pick('')">Убрать дату</button>
            <button type="button" @click="close">Закрыть</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
