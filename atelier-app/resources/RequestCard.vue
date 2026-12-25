<script setup lang="ts">
import { computed } from 'vue'
import { Link } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import CardHead from './CardHead.vue'
import Files from './Files.vue'
import Fold from './Fold.vue'
import Icon from './Icon.vue'
import NotesForm from './NotesForm.vue'
import Notices from './Notices.vue'
import { moveRequest, moving } from './move'
import { changedAt, day, tel, type OrderRequest } from './format'
import { nickUrl } from './telegram'

const props = defineProps<{ request: OrderRequest; services: Record<string, string>; heard: Record<string, string> }>()
const open = computed(() => props.request.status !== 'closed')
const TITLE = { new: 'Новая заявка: позвоните клиенту', talk: 'Согласование: договоритесь о деталях, сроке и цене', closed: 'Заявка закрыта без заказа' }
const failed = computed(() => props.request.notices.some(n => n.state === 'failed'))
const source = () => [props.request.heard_from ? props.heard[props.request.heard_from] : '',
  ...Object.entries(props.request.utm).map(([key, value]) => `utm_${key}=${value}`)].filter(Boolean).join(' · ')
</script>

<template>
  <CardHead :title="request.garment" :who="request.customer" :no="'заявка № ' + request.id"
    :due="request.desired_date ? 'Нужно к ' + day(request.desired_date) : 'Срок не указан'" />
  <div v-if="failed" class="wrongs">
    <p class="notice alert"><Icon name="alert" />Письмо не отправлено</p>
  </div>
  <Blk id="stage" :now="open">
    <div class="nowbox">
      <div>
        <p class="nowbox-title">{{ TITLE[request.status] }}</p>
        <p class="nowbox-meta">Получена {{ changedAt(request.created_at) }}</p>
      </div>
      <div class="acts">
        <button v-if="request.status === 'new'" type="button" class="btn" :disabled="!!moving" @click="moveRequest(request, 'talk')">Взять в согласование</button>
        <template v-if="open">
          <Link class="btn" :class="{ ghost: request.status === 'new' }" :href="'/atelier/orders/new?request=' + request.id" preserve-state preserve-scroll>Создать заказ</Link>
          <button type="button" class="btn ghost" :disabled="!!moving" @click="moveRequest(request, 'closed')">Закрыть без заказа</button>
        </template>
        <button v-if="request.status !== 'new'" type="button" class="btn ghost" :disabled="!!moving" @click="moveRequest(request, 'new')">Вернуть в заявки</button>
      </div>
    </div>
  </Blk>
  <div class="grid2">
    <Blk id="task">
      <dl class="kv"><dt>Услуга</dt><dd>{{ services[request.service] ?? request.service }}</dd></dl>
      <h4>Пожелания клиента</h4>
      <p :class="request.wishes ? 'pre note' : 'muted'">{{ request.wishes || 'Без пожеланий.' }}</p>
      <template v-if="request.reference_url || request.files.length">
        <h4>Пример и файлы</h4>
        <p v-if="request.reference_url"><a :href="request.reference_url" target="_blank" rel="noopener noreferrer nofollow">{{ request.reference_url }}</a></p>
        <Files :files="request.files" />
      </template>
      <template v-if="open">
        <h4>Записи к заказу</h4>
        <p class="hint">Перейдут в заказ, когда вы его создадите. Клиент их не видит.</p>
        <NotesForm :url="'/atelier/requests/' + request.id + '/notes'" :notes="request.notes ?? request.wishes" :admin-notes="request.admin_notes" />
      </template>
    </Blk>
    <Blk id="client">
      <dl class="kv">
        <dt>Имя</dt><dd>{{ request.customer }}</dd>
        <dt>Телефон</dt><dd><a :href="tel(request.phone)">{{ request.phone }}</a></dd>
        <template v-if="request.email"><dt>Почта</dt><dd><a :href="'mailto:' + request.email">{{ request.email }}</a></dd></template>
        <dt>Telegram</dt><dd><a v-if="request.telegram" :href="nickUrl(request.telegram)" target="_blank" rel="noopener noreferrer">@{{ request.telegram }}</a>
          <template v-else>{{ request.no_telegram ? 'нет или неудобно' : 'можно писать' }}</template></dd>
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
