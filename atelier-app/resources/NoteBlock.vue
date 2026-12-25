<script setup lang="ts">
import { onBeforeUnmount, reactive } from 'vue'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import SaveState from './SaveState.vue'
import { useDraft } from './draft'
/** Запись администратора отдельным блоком: комментарий видит мастер, заметки — только администратор. Сохраняется сама. */
const props = defineProps<{ field: 'notes' | 'admin_notes'; text: string | null; url: string; extra?: object }>()
const emit = defineEmits<{ saved: [answer: { id?: number | null }] }>()
const HINT = { notes: 'Мастер видит этот текст. Суммы сюда не пишите', admin_notes: 'Мастер этого не видит' }
const form = reactive<Record<string, string>>({ [props.field]: props.text ?? '' })
const { errors, failed, state, save, typed, stop } = useDraft(form, () => props.url, () => props.extra ?? {}, answer => emit('saved', answer))
onBeforeUnmount(stop)
</script>

<template>
  <Blk :id="field">
    <template #menu><SaveState :state="state" :failed="failed" @retry="save()" /></template>
    <textarea :id="'n-' + field" v-model="form[field]" class="textarea" rows="3" maxlength="2000" data-auto :aria-labelledby="'t-' + field"
      :placeholder="HINT[field]" @input="typed" @change="save()"></textarea>
    <FieldError v-if="errors[field]">{{ errors[field] }}</FieldError>
  </Blk>
</template>
