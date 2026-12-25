<script setup lang="ts">
import { computed } from 'vue'
import { Link } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import CardHead from './CardHead.vue'
import Files from './Files.vue'
import Fold from './Fold.vue'
import Icon from './Icon.vue'
import Notices from './Notices.vue'
import { closeRequest, moving } from './move'
import { goTo } from './step'
import { changedAt, day, tel, type OrderRequest } from './format'

const props = defineProps<{ request: OrderRequest; services: Record<string, string>; heard: Record<string, string> }>()
const fresh = computed(() => props.request.status === 'new')
const failed = computed(() => props.request.notices.some(n => n.state === 'failed'))
const source = () => [props.request.heard_from ? props.heard[props.request.heard_from] : '',
  ...Object.entries(props.request.utm).map(([key, value]) => `utm_${key}=${value}`)].filter(Boolean).join(' · ')
</script>

<template>
  <CardHead :title="request.garment" :who="request.customer" :no="'заявка № ' + request.id"
    :due="request.desired_date ? 'Нужно к ' + day(request.desired_date) : 'Срок не указан'" />
  <div v-if="failed" class="wrongs">
    <button type="button" class="notice alert" @click="goTo('letters')"><Icon name="alert" />Письмо не отправлено</button>
  </div>
  <Blk id="stage" :now="fresh">
    <div class="nowbox">
      <div>
        <p class="nowbox-title">{{ fresh ? 'Новая заявка: позвоните и согласуйте заказ' : 'Заявка закрыта без заказа' }}</p>
        <p class="nowbox-meta">Получена {{ changedAt(request.created_at) }}</p>
      </div>
      <div class="acts">
        <template v-if="fresh">
          <Link class="btn" :href="'/atelier/orders/new?request=' + request.id" preserve-state preserve-scroll>Создать заказ</Link>
          <button type="button" class="btn ghost" :disabled="!!moving" @click="closeRequest(request, 'closed')">Закрыть без заказа</button>
        </template>
        <button v-else type="button" class="btn ghost" :disabled="!!moving" @click="closeRequest(request, 'new')">Вернуть в новые</button>
      </div>
    </div>
  </Blk>
  <div class="grid2">
    <Blk id="task">
      <dl class="kv"><dt>Услуга</dt><dd>{{ services[request.service] ?? request.service }}</dd></dl>
      <h4>Пожелания</h4>
      <p :class="request.wishes ? 'pre note' : 'muted'">{{ request.wishes || 'Без пожеланий.' }}</p>
      <template v-if="request.reference_url || request.files.length">
        <h4>Пример и файлы</h4>
        <p v-if="request.reference_url"><a :href="request.reference_url" target="_blank" rel="noopener noreferrer nofollow">{{ request.reference_url }}</a></p>
        <Files :files="request.files" />
      </template>
    </Blk>
    <Blk id="client">
      <dl class="kv">
        <dt>Имя</dt><dd>{{ request.customer }}</dd>
        <dt>Телефон</dt><dd><a :href="tel(request.phone)">{{ request.phone }}</a></dd>
        <template v-if="request.email"><dt>Почта</dt><dd><a :href="'mailto:' + request.email">{{ request.email }}</a></dd></template>
        <dt>Telegram</dt><dd>{{ request.no_telegram ? 'нет или неудобно' : 'можно писать' }}</dd>
        <dt>Источник</dt><dd>{{ source() || 'не указан' }}</dd>
      </dl>
    </Blk>
  </div>
  <div class="folds">
    <Fold id="letters" title="Письма" :hint="request.notices.length ? 'всего ' + request.notices.length : 'ещё не было'" :alert="failed">
      <Notices :notices="request.notices" /></Fold>
    <Fold id="consents" title="Согласия" :hint="request.consent_marketing_at ? 'данные и рассылка' : 'данные, без рассылки'">
      <dl class="kv">
        <dt>Персональные данные</dt><dd>{{ changedAt(request.consent_pd_at) }}, редакция {{ request.consent_pd_version }}</dd>
        <dt>Рассылка</dt><dd>{{ request.consent_marketing_at ? 'да, ' + changedAt(request.consent_marketing_at) : 'нет' }}</dd>
      </dl>
    </Fold>
  </div>
</template>
