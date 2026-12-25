/** Ник, @ник или ссылка t.me/ник. То же правило на сервере: App\Telegram. */
export const NICK_RULE = /^(?:(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/)?@?[a-z][a-z0-9_]{4,31}\/?(?:\?.*)?$/i
export const NICK_ERROR = 'Ник начинается с латинской буквы, дальше буквы, цифры и _, всего от 5 до 32 знаков. Если ника нет, оставьте поле пустым'
export const nickUrl = (nick: string) => 'https://t.me/' + nick
