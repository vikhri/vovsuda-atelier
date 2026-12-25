<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { changeStage, moving } from './move'
import { DONE, FINISHED, itemTag, placeOf, TALK, TALKS } from './queue'
import { openPicker } from './screen'
import type { Order, OrderRequest, Titles } from './format'
/** Стадия заявки или заказа списком. Администратор выбирает любую, мастер — разрешённую сервером. Если мастеру переводить некуда — просто надпись. */
const props = defineProps<{ order?: Order; request?: OrderRequest; titles: Titles }>()
const select = ref<HTMLSelectElement>()
const item = computed(() => (props.order ?? props.request)!)
const place = computed(() => placeOf(item.value))
const options = computed((): Record<string, string> => {
  const { order, request, titles } = props
  const list = request ? { ...TALKS, ...(request.status === 'new' ? {} : { ...titles.stages, [DONE]: FINISHED }) }
    : order!.billing ? { [TALK]: TALKS[TALK], ...titles.stages, [DONE]: FINISHED } : { ...titles.stages }
  // У выбранного видно, чем закончилось: «Отменён», «Выдано».
  return { ...list, [place.value]: itemTag(item.value, titles) }
})
const shut = (key: string) => !!props.order && !props.order.billing && key !== place.value && !props.order.moves.includes(key)
/** До ответа сервера виден выбор, после — настоящая стадия: при отказе она прежняя. */
function choose() {
  const focused = document.activeElement === select.value
  changeStage(item.value, select.value!.value, props.titles, async () => {
    await nextTick()
    if (!select.value) return
    select.value.value = place.value
    if (focused && !document.querySelector('dialog[open]')) select.value.focus({ preventScroll: true })
  })
}
</script>

<template>
  <select v-if="request || order!.billing || order!.moves.length" ref="select" class="stage" :data-place="place" :value="place"
    :aria-label="'Стадия: ' + (item.garment || 'новый заказ')" :disabled="!!moving" @change="choose" @keydown="openPicker" @wheel.passive="select!.blur()">
    <option v-for="(title, key) in options" :key="key" :value="key" :data-place="key" :disabled="shut(String(key))">{{ title }}</option>
  </select>
  <span v-else class="stage" :data-place="place"><span class="sr">Состояние: </span>{{ itemTag(item, titles) }}</span>
</template>
