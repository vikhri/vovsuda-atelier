<?php

namespace App;

/** Ошибка обмена с ЮKassa. Текст — для журнала, клиентке не показывается. */
final class YookassaError extends \RuntimeException
{
    /** @param bool $final true — ЮKassa отклонила сам запрос, повтор без изменений не поможет */
    public function __construct(string $message, public readonly bool $final = false)
    {
        parent::__construct($message);
    }
}
