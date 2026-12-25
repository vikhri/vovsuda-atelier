<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
/** Два поля администратора в заявке и заказе: комментарий видит мастер, заметки — только администратор. */
const props = defineProps<{ url: string; notes: string | null; adminNotes: string | null }>()
const form = useForm({ notes: props.notes ?? '', admin_notes: props.adminNotes ?? '' })
const save = () => form.post(props.url, { preserveScroll: true, onSuccess: () => form.defaults() })
</script>

<template>
  <form class="stack" @submit.prevent="save">
    <div class="field">
      <label for="n-master">Комментарий мастеру <span class="opt">— без сумм</span></label>
      <textarea id="n-master" v-model="form.notes" class="textarea" rows="3" maxlength="2000"></textarea>
    </div>
    <div class="field">
      <label for="n-admin">Заметки по заказу <span class="opt">— мастер их не видит</span></label>
      <textarea id="n-admin" v-model="form.admin_notes" class="textarea" rows="3" maxlength="2000"></textarea>
    </div>
    <FieldError v-if="form.hasErrors">{{ Object.values(form.errors)[0] }}</FieldError>
    <div v-if="form.isDirty"><button class="btn ghost sm" :disabled="form.processing">Сохранить записи</button></div>
  </form>
</template>
