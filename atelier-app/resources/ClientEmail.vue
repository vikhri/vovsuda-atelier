<script setup lang="ts">
import { ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'

/** Почта для кабинета. need — без неё сейчас не обойтись: форма открыта сразу, её кнопка главная. */
const props = defineProps<{ id: number; email: string | null; need: boolean }>()
const editing = ref(props.need)
watch(() => props.need, need => { editing.value = need })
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
  <dt>Почта</dt>
  <dd>{{ email || 'не указана' }} <button v-if="!need" type="button" class="link small" :aria-expanded="editing"
    @click="edit">{{ editing ? 'не менять' : email ? 'изменить' : 'указать' }}</button></dd>
  <dd v-if="editing || !email" class="full">
    <form v-if="editing" class="field" @submit.prevent="save">
      <label for="c-email">Почта клиента</label>
      <div class="inline">
        <input id="c-email" v-model="form.email" class="input" type="email" autocomplete="off">
        <button class="btn" :class="{ ghost: !need }" :disabled="form.processing">Сохранить</button>
      </div>
      <FieldError v-if="form.hasErrors">Проверьте почту</FieldError>
      <span class="hint">Заказ сразу станет виден в кабинете по новой почте и пропадёт у прежней</span>
    </form>
    <span v-else class="hint">Без почты заказ не появится в кабинете, счёт не выставить</span>
  </dd>
</template>
