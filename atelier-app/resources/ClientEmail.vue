<script setup lang="ts">
import { ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'

const props = defineProps<{ id: number; email: string | null }>()
const editing = ref(false)
const form = useForm({ email: props.email ?? '' })
function edit() {
  form.email = props.email ?? ''
  form.clearErrors()
  editing.value = !editing.value
}
function save() {
  form.post('/atelier/orders/' + props.id + '/email', { preserveScroll: true, onSuccess: () => { editing.value = false } })
}
</script>

<template>
  <dt>Почта для кабинета</dt>
  <dd>{{ email || 'не указана' }} <button type="button" class="link small" :aria-expanded="editing" @click="edit">{{ editing ? 'отмена' : 'изменить' }}</button></dd>
  <dd v-if="editing || !email" class="full">
    <form v-if="editing" class="field" @submit.prevent="save">
      <label for="c-email">Почта клиента</label>
      <div class="inline">
        <input id="c-email" v-model="form.email" class="input" type="email" autocomplete="off">
        <button class="btn ghost" :disabled="form.processing">Сохранить</button>
      </div>
      <FieldError v-if="form.hasErrors">Проверьте почту</FieldError>
      <span class="hint">Заказ сразу станет виден в кабинете по новой почте и пропадёт у прежней</span>
    </form>
    <span v-else class="hint">Без почты заказ не появится в кабинете, счёт не выставить</span>
  </dd>
</template>
