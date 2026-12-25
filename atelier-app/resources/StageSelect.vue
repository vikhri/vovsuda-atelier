<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { changeStage, moving, reaches } from './move'
import { orderTag, placeOf } from './queue'
import { openPicker } from './screen'
import type { Order, Titles } from './format'
/** Стадия заказа списком: видны все, выбрать можно только разрешённые сервером. Закрытый заказ — просто надпись. */
const props = defineProps<{ order: Order; titles: Titles }>()
const select = ref<HTMLSelectElement>()
/** До ответа сервера виден выбор, после — настоящая стадия: при отказе она прежняя. */
function choose() {
  const focused = document.activeElement === select.value
  changeStage(props.order, select.value!.value, props.titles, async () => {
    await nextTick()
    if (!select.value) return
    select.value.value = props.order.stage
    if (focused) select.value.focus({ preventScroll: true })
  })
}
</script>

<template>
  <select v-if="order.moves.length || order.undo" ref="select" class="stage" :data-place="order.stage" :value="order.stage"
    :aria-label="'Стадия: ' + order.garment" :disabled="!!moving" @change="choose" @keydown="openPicker" @wheel.passive="select!.blur()">
    <option v-for="(title, key) in titles.stages" :key="key" :value="key" :data-place="key" :disabled="key !== order.stage && !reaches(order, String(key))">{{ title }}</option>
  </select>
  <span v-else class="stage" :data-place="placeOf(order)"><span class="sr">Состояние: </span>{{ orderTag(order, titles) }}</span>
</template>
