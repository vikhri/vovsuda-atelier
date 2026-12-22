<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
const props = defineProps<{
  id: number; stage: string; moves: string[]; undo: { id: number; to: string } | null
  stages: Record<string, string>
}>()
const move = useForm({ from: '', to: '' })
const back = useForm({ change: 0 })
const url = () => '/atelier/orders/' + props.id + '/stage'
function go(to: string) {
  move.from = props.stage
  move.to = to
  move.post(url(), { preserveScroll: true })
}
function revert() {
  back.change = props.undo!.id
  back.post(url() + '/undo', { preserveScroll: true })
}
</script>

<template>
  <div v-if="moves.length || undo" class="moves">
    <span v-if="moves.length">Перевести в стадию</span>
    <button v-for="to in moves" :key="to" type="button" class="outline"
      :disabled="move.processing || back.processing" @click="go(to)">{{ stages[to] ?? to }}</button>
    <button v-if="undo" type="button" class="link" :disabled="move.processing || back.processing"
      @click="revert">Вернуть в «{{ stages[undo.to] ?? undo.to }}»</button>
    <span v-if="move.hasErrors || back.hasErrors" role="alert">
      {{ move.errors.to || back.errors.change || 'Обновите очередь и повторите' }}
    </span>
  </div>
</template>
