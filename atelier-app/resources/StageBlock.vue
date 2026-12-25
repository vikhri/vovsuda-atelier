<script setup lang="ts">
import Blk from './Blk.vue'
import StageSelect from './StageSelect.vue'
import { changeStage, moving } from './move'
import { changedAt, type Order, type Titles } from './format'
import type { Step } from './step'

/** Стадия: выбор из списка и что нужно сейчас. Отмена и возврат — тоже выбор стадии. */
defineProps<{ order: Order; titles: Titles; now: Step }>()
</script>

<template>
  <Blk id="stage" :now="now.block === 'stage'">
    <StageSelect :order="order" :titles="titles" />
    <div class="nowbox">
      <div>
        <p class="nowbox-title">{{ now.title }}</p>
        <p v-if="now.meta" class="nowbox-meta">{{ now.meta }}</p>
        <p v-if="order.billing?.cancel" class="nowbox-meta">Отменён {{ changedAt(order.billing.cancel.created_at) }}. Причина: {{ order.billing.cancel.reason }}</p>
      </div>
      <button v-if="now.main === 'charge'" type="button" class="btn" :disabled="!!moving" @click="changeStage(order, 'payment', titles)">
        {{ order.handover.method === 'delivery' ? 'Выставить счёт с доставкой' : 'Клиент всё проверил, выставить счёт' }}</button>
    </div>
  </Blk>
</template>
