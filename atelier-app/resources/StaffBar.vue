<script setup lang="ts">
import logo from './img/logo-white.png'
import Icon from './Icon.vue'
import { SITE } from './site/links'
/** Тёмная шапка рабочего места: разделы и правая часть приходят из экрана. */
</script>

<template>
  <header class="adm-top on-taupe">
    <a class="logo" href="/atelier/orders" aria-label="VOVSUDA — рабочее место ателье"><img :src="logo" alt="" width="1052" height="124"></a>
    <span class="sect">Ателье</span>
    <slot />
    <a class="to-site" :href="SITE + '/'">vovsuda.com<Icon name="out" small /></a>
  </header>
</template>
