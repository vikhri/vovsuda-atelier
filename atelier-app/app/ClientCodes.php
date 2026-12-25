<?php

namespace App;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

/**
 * Одноразовые коды входа клиентки по почте. Код из 6 цифр живёт 15 минут, на него даётся 5 попыток.
 * Новый код гасит прежние, чаще раза в минуту новый код не выдаётся. В БД хранится только HMAC кода.
 */
final class ClientCodes
{
    public const MINUTES = 15;
    public const ATTEMPTS = 5;
    public const RESEND_SECONDS = 60;

    public static function normalize(string $email): string
    {
        return Str::lower(trim($email));
    }

    /** Код выдаётся только на почту, по которой в кабинете есть что показать: заказ или заявка. */
    public static function known(string $email): bool
    {
        return DB::table('orders')->where('email', $email)->exists() || RequestController::forClient($email)->exists();
    }

    /** Новый код, если на эту почту не выдавали код в последнюю минуту; иначе null. */
    public static function issue(string $email): ?string
    {
        return DB::transaction(function () use ($email) {
            DB::table('client_codes')->where('created_at', '<', now()->subDay())->delete();
            $recent = DB::table('client_codes')->where('email', $email)
                ->where('created_at', '>', now()->subSeconds(self::RESEND_SECONDS))->lockForUpdate()->exists();
            if ($recent) {
                return null;
            }
            DB::table('client_codes')->where('email', $email)->whereNull('used_at')->update(['expires_at' => now()]);
            $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
            DB::table('client_codes')->insert([
                'email' => $email, 'code_hash' => self::hash($email, $code),
                'expires_at' => now()->addMinutes(self::MINUTES), 'created_at' => now(),
            ]);
            return $code;
        });
    }

    /** Проверка кода. Неверная попытка тратит одну из пяти, верный код гасится. */
    public static function verify(string $email, string $code): bool
    {
        return DB::transaction(function () use ($email, $code) {
            $row = DB::table('client_codes')->where('email', $email)->whereNull('used_at')
                ->where('expires_at', '>', now())->orderByDesc('id')->lockForUpdate()->first();
            if (!$row || $row->attempts >= self::ATTEMPTS) {
                return false;
            }
            if (!hash_equals($row->code_hash, self::hash($email, $code))) {
                DB::table('client_codes')->where('id', $row->id)->increment('attempts');
                return false;
            }
            DB::table('client_codes')->where('id', $row->id)->update(['used_at' => now()]);
            return true;
        });
    }

    public static function send(string $email, string $code): void
    {
        $text = implode("\n", [
            'Здравствуйте!',
            '',
            'Ваш код для входа в кабинет ателье VOVSUDA: '.$code,
            '',
            'Код действует '.self::MINUTES.' минут. Если вы не запрашивали вход, просто не отвечайте на это письмо.',
            '',
            '-- ',
            'Ателье VOVSUDA',
            url('/atelier/kabinet'),
        ]);
        Mail::raw($text, fn ($m) => $m->to($email)->subject('Код входа в ателье VOVSUDA: '.$code));
    }

    private static function hash(string $email, string $code): string
    {
        return hash_hmac('sha256', $email.'|'.$code, (string) config('app.key'));
    }
}
