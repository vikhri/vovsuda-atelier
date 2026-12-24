<script setup lang="ts">
import { nextTick, ref } from 'vue'
import Icon from './Icon.vue'
import type { Attachment } from './format'
defineProps<{ files: Attachment[] }>()
const box = ref<HTMLDialogElement>()
const shown = ref<Attachment | null>(null)
async function open(file: Attachment) {
  shown.value = file
  await nextTick()
  box.value!.showModal()
}
</script>

<template>
  <div v-if="files.length" class="attach" aria-label="Вложения">
    <template v-for="file in files" :key="file.url">
      <button v-if="file.image" type="button" :aria-label="'Открыть ' + file.name" @click="open(file)">
        <img :src="file.url" :alt="file.name" loading="lazy"></button>
      <a v-else :href="file.url" target="_blank" rel="noopener"><span class="pdf">PDF<br>{{ file.name }}</span></a>
    </template>
    <dialog ref="box" class="lightbox" :aria-label="shown?.name" @click.self="box!.close()" @close="shown = null">
      <template v-if="shown">
        <div class="lb-bar"><span>{{ shown.name }}</span>
          <button type="button" aria-label="Закрыть" @click="box!.close()"><Icon name="close" /></button></div>
        <img :src="shown.url" :alt="shown.name">
      </template>
    </dialog>
  </div>
</template>
