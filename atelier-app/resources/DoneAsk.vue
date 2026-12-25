<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import { finishing, mark, onBoard, toast } from './move'
/** Перевод в «Завершённые»: изделие отдали или заказ отменяют. Открывается и с доски, и из карточки: см. changeStage. */
const box = ref<HTMLDialogElement>()
const form = useForm({ reason: '', board: false })
const cancelling = ref(false)
const give = computed(() => finishing.value?.handover.marks.find(name => name === 'issue' || name === 'send'))
const unpaid = computed(() => !give.value && !!finishing.value?.handover.awaiting_payment)
watch(finishing, async order => {
  if (!order) return
  form.reset()
  form.clearErrors()
  cancelling.value = !give.value
  await nextTick()
  box.value?.showModal()
})
function given() {
  const order = finishing.value!, name = give.value!
  box.value!.close()
  mark(order, name)
}
function cancel() {
  const order = finishing.value!
  form.board = onBoard()
  form.post(`/atelier/orders/${order.id}/cancel`, { preserveScroll: true, preserveState: true, onSuccess() {
    box.value?.close()
    toast.value = { text: `${order.garment}: заказ отменён` }
  } })
}
async function ask() {
  cancelling.value = true
  await nextTick()
  document.getElementById('done-reason')?.focus()
}
</script>

<template>
  <dialog v-if="finishing" ref="box" class="ask" aria-labelledby="done-title" @close="finishing = null">
    <form class="stack" @submit.prevent="cancel">
      <h2 id="done-title">{{ give ? 'Как завершаем заказ?' : 'Почему отменяем заказ?' }}</h2>
      <p class="hint">{{ finishing.garment }}, заказ № {{ finishing.id }}.{{ unpaid ? ' Отметить выдачу можно после полной оплаты.' : '' }}</p>
      <div v-if="!cancelling" class="acts">
        <button type="button" class="btn" @click="given">{{ give === 'issue' ? 'Изделие выдано' : 'Передано в доставку' }}</button>
        <button type="button" class="btn ghost" @click="ask">Заказ отменён</button>
      </div>
      <template v-else>
        <div class="field">
          <label for="done-reason">Причина отмены</label>
          <input id="done-reason" v-model="form.reason" class="input" maxlength="500" autocomplete="off" autofocus required>
        </div>
        <FieldError v-if="form.hasErrors">{{ form.errors.reason || 'Обновите страницу и повторите' }}</FieldError>
        <div class="acts"><button class="btn" :disabled="form.processing">Отменить заказ</button>
          <button type="button" class="btn ghost" @click="box!.close()">Не отменять</button></div>
      </template>
    </form>
  </dialog>
</template>
