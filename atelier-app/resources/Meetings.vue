<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import WhenField from './WhenField.vue'
import { isWhen } from './date'
import { DECISION, meetingTitle, whenLong, type Meeting, type Order, type Titles } from './format'
import { heldMeeting, openMeeting, type Step } from './step'

/** Примерки: ближайшая со всеми действиями, итог, новая и прошлые. Допустимые действия задаёт сервер. */
const props = defineProps<{ order: Order; titles: Titles; now: Step }>()
const here = computed(() => props.now.block === 'meet')
const current = computed(() => heldMeeting(props.order) ?? openMeeting(props.order))
const past = computed(() => props.order.meetings.filter(m => m.id !== current.value?.id).reverse())
const ACTION: Record<string, string> = {
  confirm: 'Подтверждено клиентом', held: 'Примерка состоялась', move: 'Перенести', request: 'Клиент просит перенос', noshow: 'Отметить неявку',
}
const can = (action: string) => current.value?.actions.includes(action)
/** На виду ответ клиента или итог встречи и перенос, остальное в «…». */
const shown = computed(() => ['confirm', 'held', 'move'].filter(can))
const rare = computed(() => ['request', 'noshow'].filter(can))

const url = () => '/atelier/orders/' + props.order.id + '/meetings'
const propose = useForm({ starts_at: '' })
const act = useForm({ action: '', from: '', starts_at: '', note: '' })
const result = useForm({ decision: '', outcome: '' })
/** Открытая форма: перенос, запрос переноса или новая примерка. Остальные действия — одна кнопка. */
const asking = ref('')
const box = ref<HTMLElement>()
async function ask(name: string) {
  asking.value = name
  await nextTick()
  box.value?.querySelector<HTMLElement>('form input')?.focus()
}
watch(() => [current.value?.id, current.value?.status, props.order.stage, props.order.frozen].join(), () => { asking.value = '' }, { flush: 'sync' })

/** Время дописано. Если нет, показываем ошибку, а фокус ставим в первое неверное поле. */
async function timed(form: { starts_at: string; clearErrors(): unknown; setError(field: 'starts_at', text: string): unknown }) {
  form.clearErrors()
  if (isWhen(form.starts_at)) return true
  form.setError('starts_at', 'Проверьте дату и время, например 25.12.2026 и 15:30')
  await nextTick()
  box.value?.querySelector<HTMLElement>('.when [aria-invalid=true]')?.focus()
  return false
}
async function run(action: string) {
  const meeting = current.value!
  if ((action === 'move' || action === 'request') && asking.value !== action) {
    act.clearErrors()
    act.starts_at = meeting.starts_at.slice(0, 16).replace(' ', 'T')
    act.note = ''
    return ask(action)
  }
  if (action === 'move' && !await timed(act)) return
  act.action = action
  act.from = meeting.status
  act.post(url() + '/' + meeting.id + '/status', { preserveScroll: true, onSuccess() {
    asking.value = ''
    act.reset()
  } })
}
const record = () => result.post(url() + '/' + current.value!.id + '/outcome', { preserveScroll: true, onSuccess: () => result.reset() })
async function offer() {
  if (await timed(propose)) propose.post(url(), { preserveScroll: true, onSuccess: () => propose.reset() })
}

const wish = computed(() => current.value?.status === 'reschedule' ? current.value.history.at(-1)?.note : null)
/** Прежние времена встречи, если её переносили. */
const moved = (meeting: Meeting) => [...new Set(meeting.history.map(h => h.starts_at))].filter(at => at !== meeting.starts_at).map(whenLong)
</script>

<template>
  <Blk id="meet" :now="here">
    <div ref="box" class="stack">
      <div v-if="current" class="visit">
        <p class="visit-name">{{ meetingTitle(current) }}<span class="tag" :class="current.status === 'reschedule' ? 'alert' : 'light'">{{ titles.meetingStatuses[current.status] }}</span></p>
        <p class="visit-when">{{ whenLong(current.starts_at) }}</p>
        <p v-if="wish" class="note">Пожелание клиента: «{{ wish }}»</p>
        <p v-if="moved(current).length" class="hint">Перенесено с: {{ moved(current).join(', ') }}</p>

        <form v-if="current.decisions.length" @submit.prevent="record">
          <div class="field">
            <label for="s-outcome">Правки после примерки <span v-if="result.decision === 'done'" class="opt">— если есть</span></label>
            <textarea id="s-outcome" v-model="result.outcome" class="textarea" rows="3" maxlength="2000" :required="result.decision !== 'done'"
              placeholder="Например: талия −1 см, рукав короче на 1,5 см"></textarea>
          </div>
          <fieldset>
            <legend>Что дальше</legend>
            <label v-for="decision in current.decisions" :key="decision" class="choice">
              <input v-model="result.decision" type="radio" name="decision" :value="decision" required>
              <span><b>{{ DECISION[decision] }}</b>Стадия станет «{{ titles.stages[titles.decisions[decision]] }}»</span>
            </label>
          </fieldset>
          <FieldError v-if="result.hasErrors">{{ result.errors.outcome || result.errors.decision || 'Обновите страницу и повторите' }}</FieldError>
          <div><button class="btn" :disabled="result.processing">Записать итог</button></div>
        </form>
        <form v-else-if="asking === 'move' || asking === 'request'" @submit.prevent="run(asking)">
          <WhenField v-if="asking === 'move'" id="s-move" v-model="act.starts_at" title="Новое время" :invalid="!!act.errors.starts_at" describedby="s-move-error" />
          <div v-else class="field">
            <label for="s-wish">Пожелание клиента по времени</label>
            <input id="s-wish" v-model="act.note" class="input" maxlength="500" required>
          </div>
          <div class="acts">
            <button class="btn" :disabled="act.processing">{{ asking === 'move' ? 'Предложить новое время' : 'Записать запрос' }}</button>
            <button type="button" class="btn ghost" @click="asking = ''">Не менять</button>
          </div>
        </form>
        <div v-else-if="shown.length" class="acts">
          <button v-for="action in shown" :key="action" type="button" class="btn" :class="{ ghost: now.main !== action }"
            :disabled="act.processing" @click="run(action)">{{ ACTION[action] }}</button>
          <Menu v-if="rare.length" class="dots" title="Примерка" label="Ещё действия с примеркой">
            <template #trigger><Icon name="more" /></template>
            <button v-for="action in rare" :key="action" type="button" role="menuitem" class="menu-item" @click="run(action)">{{ ACTION[action] }}</button>
          </Menu>
        </div>
        <FieldError v-if="act.hasErrors" id="s-move-error">{{ act.errors.action || act.errors.starts_at || 'Проверьте время и повторите' }}</FieldError>
      </div>

      <template v-if="order.can_meet">
        <form v-if="asking === 'meet'" class="visit" @submit.prevent="offer">
          <WhenField id="s-time" v-model="propose.starts_at" title="Время следующей примерки" :invalid="!!propose.errors.starts_at" describedby="s-time-error" />
          <FieldError v-if="propose.hasErrors" id="s-time-error">{{ propose.errors.starts_at || 'Проверьте время' }}</FieldError>
          <div class="acts">
            <button class="btn" :class="{ ghost: now.main !== 'meet' }" :disabled="propose.processing">Предложить время</button>
            <button type="button" class="btn ghost" @click="asking = ''">Не назначать</button>
          </div>
        </form>
        <div v-else><button type="button" class="btn" :class="{ ghost: now.main !== 'meet' }" @click="ask('meet')">Назначить примерку</button></div>
      </template>

      <ul v-if="past.length" class="meetings" aria-label="Прошлые примерки">
        <li v-for="meeting in past" :key="meeting.id">
          <span>{{ meetingTitle(meeting) }} · {{ whenLong(meeting.starts_at) }}</span>
          <span class="tag light">{{ titles.meetingStatuses[meeting.status] }}</span>
          <span v-if="moved(meeting).length" class="sub">Перенесено с: {{ moved(meeting).join(', ') }}</span>
          <span v-if="meeting.outcome" class="sub"><span class="pre">Правки: {{ meeting.outcome }}</span><br>{{ DECISION[meeting.decision!] }} · {{ meeting.outcome_author }}</span>
        </li>
      </ul>
      <p v-else-if="!current && !order.can_meet" class="muted">Примерок не было.</p>
    </div>
  </Blk>
</template>
