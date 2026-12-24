<script setup lang="ts">
import { computed } from 'vue'
import ClientEmail from './ClientEmail.vue'
import Crm from './Crm.vue'
import Files from './Files.vue'
import Handover from './Handover.vue'
import Icon from './Icon.vue'
import Meetings from './Meetings.vue'
import Notices from './Notices.vue'
import Payments from './Payments.vue'
import Stage from './Stage.vue'
import Step from './Step.vue'
import { day, tel, type Order, type Titles } from './format'
import { orderTag, problems } from './queue'
import { onMeeting, step } from './step'
import { story } from './story'

const props = defineProps<{ order: Order; admin: boolean; titles: Titles }>()
/** Пока на ярлыке примерка, смена стадии и отметки стоят в своих блоках. */
const busy = computed(() => onMeeting(props.order))
</script>

<template>
  <div class="acard-head">
    <div>
      <h2 tabindex="-1">{{ order.customer }}</h2>
      <p class="meta">{{ order.garment }} · № {{ order.id }} · {{ titles.services[order.service] ?? order.service }}</p>
    </div>
    <span class="tag" :class="{ light: order.frozen }">{{ orderTag(order, titles) }}</span>
  </div>
  <p v-for="text in problems(order)" :key="text" class="notice alert"><Icon name="alert" />{{ text }}</p>
  <Step :order="order" :titles="titles" />
  <div class="grid2">
    <div>
      <section class="blk">
        <h3>Клиент</h3>
        <dl class="kv">
          <dt>Телефон</dt><dd><a :href="tel(order.phone)">{{ order.phone }}</a></dd>
          <template v-if="admin">
            <ClientEmail :id="order.id" :email="order.email ?? null" />
            <dt>Telegram</dt><dd>{{ order.no_telegram ? 'нет или неудобно' : 'можно писать' }}</dd>
          </template>
        </dl>
      </section>
      <section class="blk">
        <h3>Заказ</h3>
        <dl class="kv">
          <dt>Дата выдачи</dt><dd>{{ day(order.due) }}</dd>
          <dt>Стадия</dt><dd>{{ titles.stages[order.stage] ?? order.stage }}</dd>
        </dl>
        <div v-if="busy && (order.moves.length || order.undo)" class="acts"><Stage :order="order" :stages="titles.stages" /></div>
      </section>
      <section class="blk">
        <h3>Заметки</h3>
        <p :class="order.notes ? 'pre note' : 'muted'">{{ order.notes || 'Рабочих заметок нет.' }}</p>
      </section>
      <section v-if="order.reference || order.attachments.length" class="blk">
        <h3>Из заявки</h3>
        <p v-if="order.reference"><a :href="order.reference" target="_blank" rel="noopener noreferrer nofollow">{{ order.reference }}</a></p>
        <Files :files="order.attachments" />
      </section>
      <section v-if="order.billing" class="blk">
        <h3>Расчёты</h3>
        <Payments :id="order.id" :billing="order.billing" :email="order.email ?? null"
          :delivery="order.handover.method === 'delivery'" :repair="order.service === 'repair'" :bill="step(order).kind !== 'bill'" />
      </section>
    </div>
    <div>
      <section class="blk"><h3>Примерки</h3><Meetings :meetings="order.meetings" :statuses="titles.meetingStatuses" /></section>
      <section class="blk handover">
        <h3>Получение</h3>
        <Handover :id="order.id" :receipt="order.handover" :admin="admin" :marks="busy"
          :methods="titles.methods" :states="titles.handoverStates" :inbound-states="titles.inboundStates" />
      </section>
      <section v-if="order.notices" class="blk notices"><h3>Письма клиенту</h3><Notices :notices="order.notices" /></section>
      <section v-if="order.crm" class="blk crm"><h3>RetailCRM</h3><Crm :id="order.id" :crm="order.crm" /></section>
      <section class="blk story">
        <h3>История</h3>
        <ol class="hist">
          <li v-for="(entry, index) in story(order, titles)" :key="index">
            <time :datetime="entry.at">{{ entry.time }}</time>
            <span>{{ entry.text }}<small>{{ entry.author }}</small></span>
          </li>
        </ol>
      </section>
    </div>
  </div>
</template>
