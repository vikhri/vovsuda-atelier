<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import StageSelect from './StageSelect.vue'
import { changeStage, moving } from './move'
import { changedAt, type Order, type Titles } from './format'
import type { Step } from './step'

/** Стадия: выбор из списка, что нужно сейчас, отмена заказа. */
const props = defineProps<{ order: Order; titles: Titles; now: Step }>()
const asking = ref(false)
const cancel = useForm({ reason: '' })
const act = useForm({})
const url = (name: string) => '/atelier/orders/' + props.order.id + '/' + name
const doCancel = () => cancel.post(url('cancel'), { preserveScroll: true, onSuccess() { asking.value = false; cancel.reset() } })
async function ask() {
  asking.value = true
  await nextTick()
  document.getElementById('p-reason')?.focus()
}
</script>

<template>
  <Blk id="stage" :now="now.block === 'stage'">
    <template v-if="order.billing?.can_cancel" #menu>
      <Menu class="dots" title="Заказ" label="Ещё действия с заказом">
        <template #trigger><Icon name="more" /></template>
        <button type="button" role="menuitem" class="menu-item danger" @click="ask"><Icon name="close" small />Отменить заказ</button>
      </Menu>
    </template>
    <StageSelect :order="order" :titles="titles" />
    <form v-if="asking && order.billing?.can_cancel" class="panel" @submit.prevent="doCancel">
      <div class="field"><label for="p-reason">Причина отмены</label>
        <input id="p-reason" v-model="cancel.reason" class="input" maxlength="500" required></div>
      <p class="hint">Неоплаченный счёт отзовём, вещь и ткань можно будет отдать без оплаты. Возврат денег оформите после отмены.</p>
      <FieldError v-if="cancel.hasErrors">{{ cancel.errors.reason }}</FieldError>
      <div class="acts"><button class="btn ghost sm danger" :disabled="cancel.processing">Отменить заказ № {{ order.id }}</button>
        <button type="button" class="btn ghost sm" @click="asking = false">Не отменять</button></div>
    </form>
    <div v-else class="nowbox">
      <div>
        <p class="nowbox-title">{{ now.title }}</p>
        <p v-if="now.meta" class="nowbox-meta">{{ now.meta }}</p>
        <p v-if="order.billing?.cancel" class="nowbox-meta">Отменён {{ changedAt(order.billing.cancel.created_at) }}. Причина: {{ order.billing.cancel.reason }}</p>
      </div>
      <button v-if="now.main === 'charge'" type="button" class="btn" :disabled="!!moving" @click="changeStage(order, 'payment', titles)">
        {{ order.handover.method === 'delivery' ? 'Выставить счёт с доставкой' : 'Клиент всё проверил, выставить счёт' }}</button>
      <button v-if="order.billing?.can_restore" type="button" class="btn ghost sm" :disabled="act.processing"
        @click="act.post(url('restore'), { preserveScroll: true })">Вернуть заказ в работу</button>
      <FieldError v-if="act.hasErrors">{{ Object.values(act.errors)[0] }}</FieldError>
    </div>
  </Blk>
</template>
