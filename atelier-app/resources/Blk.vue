<script setup lang="ts">
import { BLOCKS, type Block } from './step'
/** Блок карточки. now — здесь то, что нужно сделать сейчас. menu — редкие действия этого блока. */
defineProps<{ id: Block; now?: boolean }>()
</script>

<template>
  <section :id="'b-' + id" class="blk" :class="{ now }" tabindex="-1" :aria-labelledby="'t-' + id">
    <header class="blk-head"><h3 :id="'t-' + id">{{ BLOCKS[id] }}</h3><slot name="menu" /></header>
    <slot />
  </section>
</template>
