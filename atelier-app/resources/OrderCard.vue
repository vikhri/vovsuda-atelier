<script setup lang="ts">
import ClientEmail from './ClientEmail.vue'
import Crm from './Crm.vue'
import Files from './Files.vue'
import Handover from './Handover.vue'
import Meetings from './Meetings.vue'
import Notices from './Notices.vue'
import Payments from './Payments.vue'
import Stage from './Stage.vue'
import { changedAt, tel, type Order, type Titles } from './format'

const props = defineProps<{ order: Order; admin: boolean; titles: Titles }>()
const stage = (key: string) => props.titles.stages[key] ?? key
</script>

<template>
  <div class="acard-head">
    <div>
      <h2 tabindex="-1">{{ order.customer }}</h2>
      <p class="meta">{{ order.garment }} · № {{ order.id }} · {{ titles.services[order.service] ?? order.service }}</p>
    </div>
    <span class="tag" :class="{ light: order.frozen }">{{ stage(order.stage) }}</span>
  </div>
  <div class="old">
    <a :href="tel(order.phone)">{{ order.phone }}</a>
    <p class="notes">{{ order.notes || 'Нет рабочих заметок' }}</p>
    <p v-if="order.reference">Пример:
      <a :href="order.reference" target="_blank" rel="noopener noreferrer nofollow">{{ order.reference }}</a></p>
    <Files :files="order.attachments" />
    <section class="stage">
      <div class="row">Стадия <b>{{ stage(order.stage) }}</b></div>
      <p v-if="order.frozen" class="history">{{ order.cancelled ? 'Заказ отменён' : 'Изделие у клиента или в доставке' }}, стадия закрыта</p>
      <Stage :id="order.id" :stage="order.stage" :moves="order.moves" :undo="order.undo" :stages="titles.stages" />
      <ol class="history" aria-label="История стадий">
        <li v-for="(change, index) in order.history" :key="index">
          <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
          {{ change.from_stage ? stage(change.from_stage) + ' → ' : '' }}{{ stage(change.to_stage) }}
          {{ change.revert ? '· возврат' : '' }} · {{ change.author }}
        </li>
      </ol>
      <p v-if="!order.history.length" class="history">Смен стадии не записано</p>
    </section>
    <Meetings :id="order.id" :meetings="order.meetings" :can-meet="order.can_meet"
      :statuses="titles.meetingStatuses" :stages="titles.stages" :decisions="titles.decisions" />
    <Handover :id="order.id" :receipt="order.handover" :admin="admin"
      :methods="titles.methods" :states="titles.handoverStates" :inbound-states="titles.inboundStates" />
    <ClientEmail v-if="admin && order.email_history" :id="order.id" :email="order.email ?? null"
      :history="order.email_history" />
    <section v-if="admin && order.notices" class="notices">
      <div class="row">Уведомления <b>{{ order.no_telegram ? 'Почта, без Telegram' : 'Почта' }}</b></div>
      <Notices :notices="order.notices" />
    </section>
    <Payments v-if="order.billing" :id="order.id" :billing="order.billing" :email="order.email ?? null"
      :delivery="order.handover.method === 'delivery'" :repair="order.service === 'repair'" />
    <Crm v-if="order.crm" :id="order.id" :crm="order.crm" />
  </div>
</template>
