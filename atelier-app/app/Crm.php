<?php

namespace App;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;

/**
 * Клиент RetailCRM API v5: https://rest-api-docs.retailcrm.ru/v5/
 * Только запись заказов ателье и поиск клиентки. Изменения из CRM приложение не читает.
 */
final class Crm
{
    /** Права ключа, которых достаточно для передачи и проверки. */
    public const SCOPES = ['order_read', 'order_write', 'customer_read', 'customer_write', 'reference_read'];

    public static function enabled(): bool
    {
        return (bool) config('atelier.crm.url');
    }

    /**
     * Внешний ID записи ателье в CRM. Приставка обязательна: модуль магазина для Битрикса приводит
     * externalId к числу, и UUID, начинающийся с цифр, указал бы на чужой заказ магазина.
     */
    public static function ref(string $uuid): string
    {
        return 'atelier-'.$uuid;
    }

    /** Код статуса в справочнике CRM: atelier-sewing, atelier-issued и так далее. */
    public static function status(string $value): string
    {
        // Для отмены подходит штатный статус CRM.
        return $value === 'cancelled' ? config('atelier.crm.cancelled_status') : config('atelier.crm.status_prefix').$value;
    }

    /** Все статусы, которые передаёт приложение: стадии, отметки выдачи и отмена. */
    public static function statuses(): array
    {
        return [...array_map(self::status(...), array_keys(Workflow::STAGES + Handover::STATES)), self::status('cancelled')];
    }

    public static function link(?int $order): ?string
    {
        return $order ? config('atelier.crm.url').'/orders/'.$order.'/edit' : null;
    }

    public static function get(string $path, array $query = []): array
    {
        return self::call('get', $path, $query)
            ?? throw new CrmError('RetailCRM: не найдено '.$path);
    }

    /** То же, но null, если записи в CRM нет. */
    public static function find(string $path, array $query = []): ?array
    {
        return self::call('get', $path, $query);
    }

    /** Вложенные данные (заказ, клиентка, платёж) API принимает строкой JSON в поле формы. */
    public static function post(string $path, array $form): array
    {
        $form = array_map(fn ($value) => is_array($value)
            ? json_encode($value, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) : $value, $form);

        return self::call('post', $path, $form)
            ?? throw new CrmError('В RetailCRM нет этой записи: её удалили или сменили внешний ID');
    }

    private static function call(string $method, string $path, array $data): ?array
    {
        try {
            $response = Http::withHeaders(['X-API-KEY' => config('atelier.crm.key')])
                ->withoutRedirecting()->connectTimeout(10)->timeout(30)->asForm()
                ->{$method}(config('atelier.crm.url').'/api/'.$path, $data);
        } catch (ConnectionException) {
            throw new CrmError('Нет связи с RetailCRM', true);
        }
        $body = $response->json();
        if ($response->successful() && ($body['success'] ?? false) === true) {
            return $body;
        }
        $message = is_array($body) ? trim((string) ($body['errorMsg'] ?? '')) : '';
        if ($response->status() === 404 && $message === 'Not found') {
            return null;
        }
        foreach (is_array($body) ? (array) ($body['errors'] ?? []) : [] as $field => $error) {
            $message .= '; '.(is_string($field) ? $field.': ' : '')
                .(is_string($error) ? $error : json_encode($error, JSON_UNESCAPED_UNICODE));
        }

        // 400 — ошибка в данных, повтор без правки не поможет. Остальное (доступ, лимит, сбой) временное.
        throw new CrmError('RetailCRM ответила '.$response->status().($message === '' ? '' : ': '.$message),
            $response->status() !== 400);
    }
}
