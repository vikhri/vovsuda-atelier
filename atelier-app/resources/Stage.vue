<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
const props = defineProps<{ id: number; stage: string; next: string[]; stages: Record<string, string> }>()
const form = useForm({ from: '', to: '' })
function move(to: string) {
  form.from = props.stage
  form.to = to
  form.post('/atelier/orders/' + props.id + '/stage', { preserveScroll: true })
}
</script>

<template>
  <div v-if="next.length" class="moves">
    <span>Перевести в стадию</span>
    <button v-for="to in next" :key="to" type="button" class="outline" :disabled="form.processing"
      @click="move(to)">{{ stages[to] }}</button>
    <span v-if="form.hasErrors" role="alert">{{ form.errors.to || 'Обновите очередь и повторите' }}</span>
  </div>
</template>
