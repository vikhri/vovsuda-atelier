import { createApp, h, type DefineComponent } from 'vue'
import { createInertiaApp } from '@inertiajs/vue3'
import '@fontsource-variable/jost'
import './style.css'

const pages = import.meta.glob<DefineComponent>('./{Login,Queue}.vue', {
  eager: true, import: 'default',
})
createInertiaApp({
  resolve: name => pages['./' + name + '.vue'],
  setup({ el, App, props, plugin }) {
    createApp({ render: () => h(App, props) }).use(plugin).mount(el)
  },
})
