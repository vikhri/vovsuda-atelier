<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'
import { Link, useForm } from '@inertiajs/vue3'
import CardHead from './CardHead.vue'
import DateField from './DateField.vue'
import FieldError from './FieldError.vue'
import { isDate } from './date'
import type { OrderRequest } from './format'
import { NICK_ERROR } from './telegram'

const props = defineProps<{ request: OrderRequest | null; services: Record<string, string> }>()
/** Из заявки переносятся контакты, изделие, услуга, срок и записи, цену вносит администратор. */
const from = props.request
const form = useForm({
  customer: from?.customer ?? '', phone: from?.phone ?? '', email: from?.email ?? '', garment: from?.garment ?? '',
  service: from?.service ?? '', due: from?.desired_date?.slice(0, 10) ?? '', notes: from?.notes ?? from?.wishes ?? '', admin_notes: from?.admin_notes ?? '', price: '', deposit: '',
  no_telegram: from?.no_telegram ?? false, telegram: from?.telegram ?? '', request_id: from?.id ?? null,
})
type Key = 'customer' | 'phone' | 'garment' | 'price' | 'deposit'
/** Поля по блокам, как в карточке заказа. */
const CLIENT: [Key, string, string][] = [['customer', 'Имя и фамилия', 'text'], ['phone', 'Телефон', 'tel']]
const TASK: [Key, string, string][] = [['garment', 'Изделие', 'text']]
const pay = computed((): [Key, string, string][] => [['price', 'Стоимость, ₽', 'text'],
  ...(form.service === 'repair' ? [] : [['deposit', 'Первый этап, ₽', 'text'] as [Key, string, string]])])
/** Первый этап — половина стоимости, пока администратор не задал его сам. */
const half = (price: string) => {
  const value = Number(price.replace(',', '.'))
  return value > 0 ? String(Math.round(value * 50) / 100) : ''
}
watch(() => form.price, (now, before) => {
  if (form.deposit === '' || form.deposit === half(before)) form.deposit = half(now)
})
async function save() {
  form.clearErrors('due')
  if (!isDate(form.due)) {
    form.setError('due', 'Проверьте дату выдачи')
    await nextTick()
    return document.getElementById('o-due')?.focus()
  }
  form.transform(data => ({ ...data, deposit: data.service === 'repair' ? '0' : data.deposit })).post('/atelier/orders')
}
</script>

<template>
  <CardHead title="Новый заказ" />
  <p v-if="request" class="notice">Из заявки № {{ request.id }}. Вложения и пример останутся в карточке заказа.</p>
  <form class="create" @submit.prevent="save">
    <FieldError v-if="form.errors.request_id">{{ form.errors.request_id }}</FieldError>
    <fieldset class="blk">
      <legend>Задание</legend>
      <div class="field wide">
        <label for="o-service">Вид услуги</label>
        <select id="o-service" v-model="form.service" class="select" required>
          <option value="" disabled>Выберите услугу</option>
          <option v-for="(title, key) in services" :key="key" :value="key">{{ title }}</option>
        </select>
        <FieldError v-if="form.errors.service">Выберите вид услуги</FieldError>
      </div>
      <div v-for="[key, title, type] in TASK" :key="key" class="field">
        <label :for="'o-' + key">{{ title }}</label>
        <input :id="'o-' + key" v-model="form[key]" class="input" :type="type" required autocomplete="off"
          :inputmode="key === 'price' || key === 'deposit' ? 'decimal' : undefined"
          :aria-invalid="!!form.errors[key]" :aria-describedby="'oe-' + key">
        <FieldError v-if="form.errors[key]" :id="'oe-' + key">Проверьте поле «{{ title }}»{{ /^[А-Я]/.test(form.errors[key]!) ? '. ' + form.errors[key] : '' }}</FieldError>
      </div>
      <div class="field">
        <label for="o-due">Дата выдачи</label>
        <DateField id="o-due" v-model="form.due" :invalid="!!form.errors.due" describedby="oe-due" />
        <FieldError v-if="form.errors.due" id="oe-due">Проверьте дату выдачи</FieldError>
      </div>
      <div class="field wide">
        <label for="o-notes">Комментарий мастеру <span class="opt">— без сумм</span></label>
        <textarea id="o-notes" v-model="form.notes" class="textarea" rows="3" maxlength="2000"></textarea>
      </div>
      <div class="field wide">
        <label for="o-admin-notes">Заметки по заказу <span class="opt">— мастер их не видит</span></label>
        <textarea id="o-admin-notes" v-model="form.admin_notes" class="textarea" rows="3" maxlength="2000"></textarea>
      </div>
    </fieldset>
    <fieldset class="blk">
      <legend>Клиент</legend>
      <div v-for="[key, title, type] in CLIENT" :key="key" class="field">
        <label :for="'o-' + key">{{ title }}</label>
        <input :id="'o-' + key" v-model="form[key]" class="input" :type="type" required autocomplete="off"
          :inputmode="key === 'price' || key === 'deposit' ? 'decimal' : undefined"
          :aria-invalid="!!form.errors[key]" :aria-describedby="'oe-' + key">
        <FieldError v-if="form.errors[key]" :id="'oe-' + key">Проверьте поле «{{ title }}»{{ /^[А-Я]/.test(form.errors[key]!) ? '. ' + form.errors[key] : '' }}</FieldError>
      </div>
      <div class="field wide">
        <label for="o-email">Почта клиента <span class="opt">— для входа в кабинет</span></label>
        <input id="o-email" v-model="form.email" class="input" type="email" autocomplete="off" :aria-invalid="!!form.errors.email" aria-describedby="oe-email">
        <FieldError v-if="form.errors.email" id="oe-email">Проверьте почту</FieldError>
      </div>
      <div class="field wide">
        <label for="o-telegram">Ник в Telegram <span class="opt">— необязательно</span></label>
        <input id="o-telegram" v-model="form.telegram" class="input" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="200"
          :disabled="form.no_telegram" :aria-invalid="!!form.errors.telegram" aria-describedby="oe-telegram">
        <FieldError v-if="form.errors.telegram" id="oe-telegram">{{ NICK_ERROR }}</FieldError>
      </div>
      <label class="check wide"><input v-model="form.no_telegram" type="checkbox" @change="form.clearErrors('telegram')">Нет Telegram или неудобно получать в нём сообщения</label>
    </fieldset>
    <fieldset class="blk">
      <legend>Оплата</legend>
      <div v-for="[key, title, type] in pay" :key="key" class="field">
        <label :for="'o-' + key">{{ title }}</label>
        <input :id="'o-' + key" v-model="form[key]" class="input" :type="type" required autocomplete="off"
          :inputmode="key === 'price' || key === 'deposit' ? 'decimal' : undefined"
          :aria-invalid="!!form.errors[key]" :aria-describedby="'oe-' + key">
        <FieldError v-if="form.errors[key]" :id="'oe-' + key">Проверьте поле «{{ title }}»{{ /^[А-Я]/.test(form.errors[key]!) ? '. ' + form.errors[key] : '' }}</FieldError>
      </div>
      <p class="hint wide">{{ form.service === 'repair' ? 'Ремонт оплачивается целиком, когда клиент посмотрит готовую вещь.'
        : 'Счёт на первый этап уйдёт клиенту сразу после создания заказа, остальное оплачивается перед выдачей. Обычно пополам.' }}</p>
    </fieldset>
    <div class="acts">
      <button class="btn" :class="{ loading: form.processing }" :disabled="form.processing">Создать заказ</button>
      <Link class="btn ghost" :href="request ? '/atelier/requests/' + request.id : '/atelier/orders'" preserve-state preserve-scroll>Не создавать</Link>
    </div>
  </form>
</template>
