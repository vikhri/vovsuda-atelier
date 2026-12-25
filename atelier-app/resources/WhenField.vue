<script setup lang="ts">
import { ref, watch } from 'vue'
import DateField from './DateField.vue'
import { isDate, isTime, readTime, typeTime } from './date'
/**
 * Дата и время примерки вместо input type="datetime-local": у того язык и порядок задаёт браузер.
 * В модели ГГГГ-ММ-ДДTЧЧ:ММ, а пока не дописано — введённый текст: перед отправкой проверьте isWhen.
 */
const model = defineModel<string>({ required: true })
defineProps<{ id: string; title: string; invalid?: boolean; describedby?: string }>()

const split = () => { const [date = '', time = ''] = model.value.split('T'); return { date, time } }
const parts = ref(split())
const text = ref(parts.value.time)
const join = () => parts.value.date || parts.value.time ? parts.value.date + 'T' + parts.value.time : ''
watch(parts, () => { model.value = join() }, { deep: true, flush: 'sync' })
watch(model, value => {
  if (value === join()) return
  parts.value = split()
  text.value = parts.value.time
})
function type(event: Event) {
  text.value = typeTime(event.target as HTMLInputElement, text.value)
  parts.value.time = readTime(text.value)
}
const finish = () => { text.value = parts.value.time = readTime(text.value, true) }
</script>

<template>
  <fieldset class="when">
    <legend>{{ title }}</legend>
    <div class="field">
      <label :for="id">Дата</label>
      <DateField :id="id" v-model="parts.date" :invalid="invalid && !isDate(parts.date)" :describedby="describedby" />
    </div>
    <div class="field">
      <label :for="id + '-time'">Время</label>
      <input :id="id + '-time'" :value="text" class="input" type="text" inputmode="numeric" autocomplete="off" placeholder="ЧЧ:ММ"
        :aria-invalid="invalid && !isTime(parts.time)" :aria-describedby="describedby" @input="type" @blur="finish" @keydown.enter="finish">
    </div>
  </fieldset>
</template>
