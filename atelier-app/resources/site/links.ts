/** Меню и контакты текущего сайта vovsuda.com, сняты 24.12.2026. Меняются на сайте — поправить здесь. */
export const SITE = 'https://vovsuda.com'
export const PHONE = '+7 916 793-52-08'
export const TEL = 'tel:+79167935208'
export const EMAIL = 'info@vovsuda.com'
/** Чат с магазином, как в шапке сайта. */
export const CHAT = 'https://t.me/vovsuda_care_bot'

export const buyers = [
  ['Условия оплаты', '/help/payment/'], ['Условия доставки', '/help/delivery/'],
  ['Возврат', '/help/warranty/'], ['Лояльность', '/help/programma-loyalnosti/'],
] as const
export const catalog = [
  ['Все товары', '/catalog/vse-tovary/'], ['Аксессуары', '/catalog/aksessuary/'], ['Баня', '/catalog/banya/'],
  ['Блузки и рубашки', '/catalog/bluzki-i-rubashki/'], ['Брюки и шорты', '/catalog/bryuki-i-shorty/'],
  ['Верхняя одежда', '/catalog/verkhnyaya-odezhda/'], ['Жакеты и жилеты', '/catalog/zhakety-i-zhilety/'],
  ['Платья', '/catalog/platya/'], ['Трикотаж', '/catalog/trikotazh/'],
  ['Футболки и топы', '/catalog/futbolki-i-topy/'], ['Юбки', '/catalog/yubki/'],
] as const
/** Верхнее меню. «Покупателям» раскрывает список buyers. */
export const menu = [
  ['О нас', '/company/'], ['Коллекции', '/lookbooks/'], ['Блог', '/blog/'], ['Стилистам', '/stylists/'],
  ['Контакты', '/contacts/'], ['Покупателям', '/help/'], ['Афиша', '/afisha'],
] as const
export const drawer = [
  ['Главная', '/'], ['О нас', '/company/'], ['Образы', '/lookbooks/'], ['Блог', '/blog/'], ['Стилистам', '/stylists/'],
  ['Контакты', '/contacts/'], ['Коллекции', '/lookbooks/'], ['Покупателям', '/help/'], ['Афиша', '/afisha'],
] as const
export const tools = [
  { title: 'Войти', menu: 'Кабинет', url: '/personal/', icon: 'user', menuIcon: 'user' },
  { title: 'Сравнение', menu: 'Сравнение', url: '/catalog/compare.php', icon: 'compare', menuIcon: 'compareMenu' },
  { title: 'Избранное', menu: 'Избранное', url: '/personal/favorite/', icon: 'heart', menuIcon: 'heart' },
  { title: 'Корзина', menu: 'Корзина', url: '/basket/', icon: 'cart', menuIcon: 'cart' },
] as const
