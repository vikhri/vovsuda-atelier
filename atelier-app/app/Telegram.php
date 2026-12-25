<?php

namespace App;

/** Ник в Telegram: принимаем nick, @nick и ссылку t.me/nick, храним nick. */
class Telegram
{
    /** То же правило в форме: resources/telegram.ts. */
    private const NICK = '~^(?:(?:https?://)?(?:www\.)?(?:t|telegram)\.me/)?@?([a-z][a-z0-9_]{4,31})/?(?:\?.*)?$~iD';

    /** Правила поля. С отметкой «нет Telegram» ник не нужен. */
    public const RULES = ['exclude_if:no_telegram,true', 'nullable', 'string', 'max:200', 'regex:'.self::NICK];

    /** Ник из проверенного поля. */
    public static function nick(?string $value): ?string
    {
        return $value !== null && preg_match(self::NICK, $value, $match) ? $match[1] : null;
    }
}
