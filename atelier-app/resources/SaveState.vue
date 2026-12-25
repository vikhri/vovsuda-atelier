<script setup lang="ts">
import FieldError from './FieldError.vue'
/** Сохраняется само: видно, что сохранилось, а если нет — почему. */
defineProps<{ state: string; failed: string }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <FieldError v-if="failed">{{ failed }} <button type="button" class="link" @click="$emit('retry')">Повторить</button></FieldError>
  <span v-else class="saved" role="status">{{ { saving: 'Сохраняем…', saved: 'Сохранено' }[state] ?? '' }}</span>
</template>
