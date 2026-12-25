<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { changeStage, shipping } from './move'
import type { Titles } from './format'
/** Цена доставки перед последним счётом. Открывается и с доски, и из карточки: см. changeStage. */
const props = defineProps<{ titles: Titles }>()
const box = ref<HTMLDialogElement>()
const delivery = ref('')
watch(shipping, async order => {
  if (!order) return
  delivery.value = order.billing?.delivery ? String(order.billing.delivery / 100) : ''
  await nextTick()
  box.value?.showModal()
})
function send() {
  const order = shipping.value!
  box.value!.close()
  changeStage(order, 'payment', props.titles, undefined, delivery.value.trim())
}
</script>

<template>
  <dialog v-if="shipping" ref="box" class="ask" aria-labelledby="ask-title" @close="shipping = null">
    <form class="stack" @submit.prevent="send">
      <h2 id="ask-title">Счёт с доставкой</h2>
      <p class="hint">{{ shipping.garment }}, заказ № {{ shipping.id }}. Счёт на остаток и доставку уйдёт клиенту сразу.</p>
      <div class="field">
        <label for="ask-delivery">Доставка, ₽ <span class="opt">— если бесплатно, поставьте 0</span></label>
        <input id="ask-delivery" v-model="delivery" class="input" inputmode="decimal" pattern="\s*\d{1,8}([.,]\d{1,2})?\s*"
          title="Сумма в рублях, например 600" autocomplete="off" autofocus required>
      </div>
      <div class="acts"><button class="btn">Выставить счёт</button>
        <button type="button" class="btn ghost" @click="box!.close()">Не выставлять</button></div>
    </form>
  </dialog>
</template>
