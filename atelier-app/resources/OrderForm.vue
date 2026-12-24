<script setup lang="ts">
import { computed, watch } from 'vue'
import { Link, useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import type { OrderRequest } from './format'

const props = defineProps<{ request: OrderRequest | null; services: Record<string, string> }>()
/** Из заявки переносятся контакты, изделие, услуга, срок и пожелания, цену вносит администратор. */
const from = props.request
const form = useForm({
  customer: from?.customer ?? '', phone: from?.phone ?? '', email: from?.email ?? '', garment: from?.garment ?? '',
  service: from?.service ?? '', due: from?.desired_date?.slice(0, 10) ?? '', notes: from?.wishes ?? '', price: '', deposit: '',
  no_telegram: from?.no_telegram ?? false, request_id: from?.id ?? null,
})
const fields = [
  ['customer', 'Имя и фамилия', 'text'], ['phone', 'Телефон', 'tel'],
  ['garment', 'Изделие', 'text'], ['due', 'Дата выдачи', 'date'],
  ['price', 'Стоимость, ₽', 'text'], ['deposit', 'Первый этап, ₽', 'text'],
] as const
const shown = computed(() => fields.filter(([key]) => key !== 'deposit' || form.service !== 'repair'))
/** Первый этап — половина стоимости, пока администратор не задал его сам. */
const half = (price: string) => {
  const value = Number(price.replace(',', '.'))
  return value > 0 ? String(Math.round(value * 50) / 100) : ''
}
watch(() => form.price, (now, before) => {
  if (form.deposit === '' || form.deposit === half(before)) form.deposit = half(now)
})
const save = () => form.transform(data => ({ ...data, deposit: data.service === 'repair' ? '0' : data.deposit })).post('/atelier/orders')
</script>

<template>
  <div class="acard-head"><h2 tabindex="-1">Новый заказ</h2></div>
  <p v-if="request" class="notice">Из заявки № {{ request.id }}. Вложения и пример останутся в карточке заказа.</p>
  <form class="create" @submit.prevent="save">
    <FieldError v-if="form.errors.request_id" class="wide">{{ form.errors.request_id }}</FieldError>
    <div class="field wide">
      <label for="o-service">Вид услуги</label>
      <select id="o-service" v-model="form.service" class="select" required>
        <option value="" disabled>Выберите услугу</option>
        <option v-for="(title, key) in services" :key="key" :value="key">{{ title }}</option>
      </select>
      <FieldError v-if="form.errors.service">Выберите вид услуги</FieldError>
    </div>
    <div v-for="[key, title, type] in shown" :key="key" class="field">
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
    <label class="check wide"><input v-model="form.no_telegram" type="checkbox">Нет Telegram или неудобно получать в нём сообщения</label>
    <div class="field wide">
      <label for="o-notes">Заметки для мастера <span class="opt">— без сумм</span></label>
      <textarea id="o-notes" v-model="form.notes" class="textarea" rows="3" maxlength="2000"></textarea>
    </div>
    <p class="hint wide">{{ form.service === 'repair' ? 'Ремонт оплачивается целиком, когда вещь готова.'
      : 'Первый этап оплачивается до начала работы, остальное — до выдачи. Обычно пополам.' }} Счёт выставите в карточке заказа.</p>
    <div class="acts wide">
      <button class="btn" :class="{ loading: form.processing }" :disabled="form.processing">Создать заказ</button>
      <Link class="btn ghost" :href="request ? '/atelier/requests/' + request.id : '/atelier/orders'" preserve-state preserve-scroll>Отмена</Link>
    </div>
  </form>
</template>
