<script setup lang="ts">
import { ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import { changedAt, meetingTitle, when, type Meeting } from './format'

const props = defineProps<{
  id: number; meetings: Meeting[]; canMeet: boolean
  statuses: Record<string, string>; stages: Record<string, string>; decisions: Record<string, string>
}>()
const ACTION: Record<string, string> = {
  confirm: 'Подтверждено клиентом', request: 'Просит перенос', move: 'Перенести',
  held: 'Примерка состоялась', noshow: 'Неявка',
}
const DECISION: Record<string, string> = { again: 'Нужна ещё примерка', finish: 'Можно заканчивать' }
const url = () => '/atelier/orders/' + props.id + '/meetings'
const propose = useForm({ starts_at: '' })
const act = useForm({ action: '', from: '', starts_at: '', note: '' })
const result = useForm({ decision: '', outcome: '' })
/** Перенос и запрос переноса требуют ввода, остальные действия — одна кнопка. */
const asking = ref('')

function run(meeting: Meeting, action: string) {
  if ((action === 'move' || action === 'request') && asking.value !== action) {
    asking.value = action
    act.starts_at = meeting.starts_at.replace(' ', 'T')
    act.note = ''
    return
  }
  act.action = action
  act.from = meeting.status
  act.post(url() + '/' + meeting.id + '/status', { preserveScroll: true, onSuccess() {
    asking.value = ''
    act.reset()
  } })
}
function record(meeting: Meeting) {
  result.post(url() + '/' + meeting.id + '/outcome', { preserveScroll: true, onSuccess: () => result.reset() })
}
function offer() {
  propose.post(url(), { preserveScroll: true, onSuccess: () => propose.reset() })
}
</script>

<template>
  <section class="meetings">
    <div class="row">Примерки</div>
    <p v-if="!meetings.length" class="history">Примерок пока не было</p>
    <article v-for="meeting in meetings" :key="meeting.id" class="meeting">
      <div class="row">
        <b>{{ meetingTitle(meeting) }} · {{ when(meeting.starts_at) }}</b>
        <span class="tag" :class="{ alert: meeting.status === 'reschedule' }">{{ statuses[meeting.status] }}</span>
      </div>
      <div v-if="meeting.actions.length" class="moves">
        <button v-for="action in meeting.actions" :key="action" type="button" class="outline"
          :disabled="act.processing" @click="run(meeting, action)">{{ ACTION[action] }}</button>
      </div>
      <form v-if="asking && meeting.actions.includes(asking)" @submit.prevent="run(meeting, asking)">
        <label v-if="asking === 'move'">Новое время
          <input v-model="act.starts_at" type="datetime-local" required>
        </label>
        <label v-else>Пожелание клиента по времени
          <input v-model="act.note" maxlength="500" required>
        </label>
        <button :disabled="act.processing">{{ asking === 'move' ? 'Предложить новое время' : 'Записать запрос' }}</button>
      </form>
      <span v-if="act.hasErrors && meeting.actions.length" role="alert">
        {{ act.errors.action || 'Проверьте время и повторите' }}
      </span>
      <form v-if="meeting.decisions.length" class="outcome" @submit.prevent="record(meeting)">
        <label>Правки после примерки
          <textarea v-model="result.outcome" rows="3" maxlength="2000" required></textarea>
        </label>
        <fieldset>
          <legend>Что дальше</legend>
          <label v-for="decision in meeting.decisions" :key="decision" class="choice">
            <input v-model="result.decision" type="radio" name="decision" :value="decision" required>
            {{ DECISION[decision] }} · «{{ stages[decisions[decision]] }}»
          </label>
        </fieldset>
        <span v-if="result.hasErrors" role="alert">{{ result.errors.outcome || result.errors.decision || 'Обновите очередь' }}</span>
        <button :disabled="result.processing">Записать итог</button>
      </form>
      <p v-else-if="meeting.status === 'held' && !meeting.outcome" role="alert">Итог примерки не записан</p>
      <p v-if="meeting.outcome" class="notes">Правки: {{ meeting.outcome }}
        <br>{{ DECISION[meeting.decision!] }} · {{ meeting.outcome_author }}</p>
      <ol class="history" aria-label="История встречи">
        <li v-for="(change, index) in meeting.history" :key="index">
          <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
          {{ statuses[change.to] }}
          <template v-if="index && meeting.history[index - 1].starts_at !== change.starts_at">
            · {{ when(meeting.history[index - 1].starts_at) }} → {{ when(change.starts_at) }}</template>
          <template v-if="change.note"> · «{{ change.note }}»</template>
          · {{ change.author }}
        </li>
      </ol>
    </article>
    <form v-if="canMeet" class="offer" @submit.prevent="offer">
      <label>Время следующей примерки
        <input v-model="propose.starts_at" type="datetime-local" required>
      </label>
      <span v-if="propose.hasErrors" role="alert">{{ propose.errors.starts_at || 'Проверьте время' }}</span>
      <button :disabled="propose.processing">Предложить время</button>
    </form>
  </section>
</template>
