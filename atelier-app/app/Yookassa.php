<?php

namespace App;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;

/** Клиент API ЮKassa v3, только тестовый магазин: https://yookassa.ru/developers/using-api/interaction-format */
final class Yookassa
{
    public const URL = 'https://api.yookassa.ru';

    public static function enabled(): bool
    {
        return (bool) config('atelier.yookassa.key');
    }

    /** Настройки магазина. Боевой ключ отклоняется: приложение пока работает только с тестовыми оплатами. */
    public static function config(string $shop, string $key, string $url = self::URL): ?array
    {
        if ($shop === '' && $key === '') {
            return null;
        }
        if (!ctype_digit($shop) || !str_starts_with($key, 'test_')) {
            throw new \RuntimeException('YOOKASSA_SHOP_ID and a test_ YOOKASSA_SECRET_KEY are required together.');
        }
        return ['shop' => $shop, 'key' => $key, 'url' => $url];
    }

    /** Повтор с тем же ключом и данными в течение 24 часов возвращает тот же платёж. */
    public static function create(string $key, int $kopecks, string $description, string $return): array
    {
        return self::call('post', 'payments', [
            'amount' => ['value' => self::value($kopecks), 'currency' => 'RUB'],
            'capture' => true,
            'confirmation' => ['type' => 'redirect', 'return_url' => $return],
            'description' => mb_substr($description, 0, 128),
            'metadata' => ['attempt' => $key],
        ], $key);
    }

    public static function payment(string $id): array
    {
        return self::call('get', 'payments/'.rawurlencode($id));
    }

    /** Сумма строкой, как её ждёт и возвращает API: 17000.00 */
    public static function value(int $kopecks): string
    {
        return intdiv($kopecks, 100).'.'.str_pad((string) ($kopecks % 100), 2, '0', STR_PAD_LEFT);
    }

    private static function call(string $method, string $path, array $data = [], ?string $key = null): array
    {
        $config = config('atelier.yookassa');
        try {
            $response = Http::withBasicAuth($config['shop'], $config['key'])
                ->withHeaders($key ? ['Idempotence-Key' => $key] : [])
                ->withoutRedirecting()->connectTimeout(10)->timeout(35)->asJson()
                ->{$method}($config['url'].'/v3/'.$path, $data);
        } catch (ConnectionException) {
            throw new YookassaError('Нет связи с ЮKassa');
        }
        $body = $response->json();
        if ($response->status() === 200 && is_string($body['id'] ?? null) && is_string($body['status'] ?? null)) {
            return $body;
        }
        throw new YookassaError('ЮKassa ответила '.$response->status().': '
            .mb_substr(trim(($body['code'] ?? '').' '.($body['parameter'] ?? '').' '.($body['description'] ?? '')), 0, 300));
    }
}
