<?php

namespace App;

/** Ошибка обмена с RetailCRM. */
final class CrmError extends \RuntimeException
{
    /** @param bool $temporary true — связь, доступ или лимит: повторяем сами; false — CRM отклонила данные */
    public function __construct(string $message, public readonly bool $temporary = false)
    {
        parent::__construct(mb_substr($message, 0, 500));
    }
}
