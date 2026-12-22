<?php

namespace App;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Mail;

/** Письмо об ошибке на стенде: не чаще раза в 10 минут, без тела запроса и персональных данных. */
final class Alert
{
    public static function error(\Throwable $e): void
    {
        $to = config('atelier.alert_to');
        if (!app()->environment('staging') || !$to || !Cache::add('atelier:alert', 1, 600)) {
            return;
        }
        $where = app()->runningInConsole() ? 'artisan' : request()->method().' '.request()->path();
        $text = implode("\n", [
            'Ошибка на стенде '.config('app.url'),
            now()->toDateTimeString().' · '.$where,
            get_class($e).': '.mb_substr($e->getMessage(), 0, 300),
            str_replace(base_path().'/', '', $e->getFile()).':'.$e->getLine(),
            '',
            'Подробности в storage/logs. Следующее письмо — не раньше чем через 10 минут.',
        ]);
        try {
            Mail::raw($text, fn ($m) => $m->to($to)->subject('Ателье, стенд: ошибка '.class_basename($e)));
        } catch (\Throwable) {
            // Ошибка отправки не должна скрывать исходную: она уже уходит в журнал.
        }
    }
}
