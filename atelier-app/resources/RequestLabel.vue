<script setup lang="ts">
import { computed } from 'vue'
/** Ярлык заявки: справа от формы заполняется по мере ввода, после отправки получает номер. */
const props = defineProps<{
  service?: string; repair: boolean; garment: string; customer: string; date: string | null; files: number; link: boolean; number?: number
}>()
const day = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' })
const rows = computed(() => [
  ['Услуга', props.service, 'не выбрана'],
  [props.repair ? 'Вещь' : 'Изделие', props.garment, '—'],
  ['Для', props.customer, '—'],
  ['К дате', props.date && day.format(new Date(props.date + 'T00:00:00')), 'по готовности'],
  ['Вложения', [props.files && 'файлов: ' + props.files, props.link && 'ссылка'].filter(Boolean).join(', '), 'нет'],
])
</script>

<template>
  <aside class="req-label label on-taupe" aria-label="Ваша заявка">
    <div class="label-title">VOVSUDA · Ателье</div>
    <dl class="tagrows">
      <div v-for="[key, value, empty] in rows" :key="key!" class="tagrow">
        <dt class="label-key">{{ key }}</dt><dd class="label-val" :class="{ empty: !value }">{{ value || empty }}</dd>
      </div>
      <div v-if="number" class="tagrow stitch-in">
        <svg class="stitch-line" viewBox="0 0 600 1" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1=".5" x2="600" y2=".5" /></svg>
        <dt class="label-key fresh">Статус</dt><dd class="label-val fresh">Принята · № {{ number }}</dd>
      </div>
    </dl>
    <p class="tag-foot"><slot /></p>
  </aside>
</template>
