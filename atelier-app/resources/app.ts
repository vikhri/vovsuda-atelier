import { createApp, h, type DefineComponent } from 'vue'
import { createInertiaApp } from '@inertiajs/vue3'
import axios from 'axios'
import '@fontsource-variable/jost'
import './style.css'
import './site/site.css'
import './landing.css'
import './atelier.css'
import './old.css'

// Inertia отправляет CSRF через axios: cookie ателье называется по-своему, см. App\Csrf.
axios.defaults.xsrfCookieName = document.querySelector<HTMLMetaElement>('meta[name=atelier-xsrf]')!.content

const pages = import.meta.glob<DefineComponent>('./{Applied,Apply,Cabinet,CabinetOrder,ClientLogin,Invite,Landing,Login,Queue,Staff}.vue', {
  eager: true, import: 'default',
})
createInertiaApp({
  resolve: name => pages['./' + name + '.vue'],
  setup({ el, App, props, plugin }) {
    createApp({ render: () => h(App, props) }).use(plugin).mount(el)
  },
})
