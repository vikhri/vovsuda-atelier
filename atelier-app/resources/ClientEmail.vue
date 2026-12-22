<script setup lang="ts">
import { ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import { changedAt } from './format'

const props = defineProps<{
  id: number; email: string | null
  history: { from: string | null; to: string | null; author: string; created_at: string }[]
}>()
const editing = ref(false)
const form = useForm({ email: props.email ?? '' })
function edit() {
  form.email = props.email ?? ''
  form.clearErrors()
  editing.value = true
}
function save() {
  form.post('/atelier/orders/' + props.id + '/email', { preserveScroll: true, onSuccess: () => { editing.value = false } })
}
</script>

<template>
  <section class="client-email">
    <div class="row">Почта для кабинета
      <b v-if="!editing">{{ email || 'не указана' }}</b>
      <button v-if="!editing" type="button" class="link" @click="edit">Изменить</button>
    </div>
    <p v-if="!email && !editing" class="history">Без почты клиентка не увидит заказ в кабинете</p>
    <form v-if="editing" @submit.prevent="save">
      <label>Почта клиентки<input v-model="form.email" type="email" autocomplete="off"></label>
      <span v-if="form.hasErrors" role="alert">Проверьте почту</span>
      <button :disabled="form.processing">Сохранить</button>
    </form>
    <p v-if="editing" class="history">Заказ сразу станет виден в кабинете по новой почте и пропадёт у прежней</p>
    <ol v-if="history.length" class="history" aria-label="История почты">
      <li v-for="(change, index) in history" :key="index">
        <time :datetime="change.created_at">{{ changedAt(change.created_at) }}</time>
        {{ change.from || 'без почты' }} → {{ change.to || 'без почты' }} · {{ change.author }}
      </li>
    </ol>
  </section>
</template>
