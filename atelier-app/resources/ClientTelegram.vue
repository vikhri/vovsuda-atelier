<script setup lang="ts">
import { ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import { NICK_ERROR, nickUrl } from './telegram'

/** Ник клиента в заказе: ссылка на переписку и исправление. */
const props = defineProps<{ id: number; nick: string | null; none: boolean }>()
const editing = ref(false)
const form = useForm({ telegram: '' })
function edit() {
  form.telegram = props.nick ?? ''
  form.clearErrors()
  editing.value = !editing.value
}
function save() {
  form.post('/atelier/orders/' + props.id + '/telegram', { preserveScroll: true, onSuccess: () => { editing.value = false } })
}
</script>

<template>
  <dt>Telegram</dt>
  <dd><a v-if="nick" :href="nickUrl(nick)" target="_blank" rel="noopener noreferrer">@{{ nick }}</a>
    <template v-else>{{ none ? 'нет или неудобно' : 'можно писать' }}</template>
    <button type="button" class="link small" :aria-expanded="editing" aria-controls="telegram-edit"
      @click="edit">{{ editing ? 'не менять' : nick ? 'изменить' : 'указать ник' }}</button></dd>
  <dd v-if="editing" id="telegram-edit" class="full">
    <form class="field" @submit.prevent="save">
      <label for="c-telegram">Ник в Telegram</label>
      <div class="inline">
        <input id="c-telegram" v-model="form.telegram" class="input" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="200"
          :aria-invalid="form.hasErrors" aria-describedby="ce-telegram">
        <button class="btn ghost" :disabled="form.processing">Сохранить</button>
      </div>
      <FieldError v-if="form.hasErrors" id="ce-telegram">{{ NICK_ERROR }}</FieldError>
    </form>
  </dd>
</template>
