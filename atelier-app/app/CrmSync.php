<?php

namespace App;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Односторонняя передача заказов ателье в RetailCRM. Правила — в README, «Передача в RetailCRM».
 *
 * Событие пишется в crm_jobs в той же транзакции, что и само изменение. Отправляет их
 * atelier:crm-sync по cron: сбой CRM не мешает работе ателье. Перед созданием записи
 * приложение ищет её в CRM по внешнему ID, поэтому повтор после обрыва не создаёт дубль.
 */
final class CrmSync
{
    /** Минуты до следующей попытки после временной ошибки, дальше — раз в час. */
    private const BACKOFF = [1, 5, 15, 60];
    /** Один запуск не дольше стольких секунд, остаток уйдёт в следующий. */
    private const SECONDS = 240;
    private const TIMEZONE = 'Europe/Moscow';

    public static function order(int $order, string $uuid, string $status): void
    {
        self::add($order, 'order:'.$uuid, 'order', $status);
    }

    /** @param string $event событие истории: stage:<id> или handover:<id> */
    public static function status(int $order, string $event, string $status): void
    {
        self::add($order, $event, 'status', $status);
    }

    public static function payment(int $order, string $uuid): void
    {
        self::add($order, 'payment:'.$uuid, 'payment', $uuid);
    }

    public static function refund(int $order, string $uuid): void
    {
        self::add($order, 'refund:'.$uuid, 'refund', $uuid);
    }

    /** Новая цена или доставка: уходят те, что действуют в момент отправки. */
    public static function totals(int $order): void
    {
        self::add($order, 'totals:'.Str::uuid(), 'totals', '');
    }

    public static function cancelled(int $order): void
    {
        self::add($order, 'cancel:'.Str::uuid(), 'status', 'cancelled');
    }

    public static function restored(int $order, string $stage): void
    {
        self::add($order, 'restore:'.Str::uuid(), 'status', $stage);
    }

    private static function add(int $order, string $key, string $kind, string $value): void
    {
        DB::table('crm_jobs')->insertOrIgnore([
            'order_id' => $order, 'key' => $key, 'kind' => $kind, 'value' => $value,
            'state' => 'pending', 'next_at' => now(), 'created_at' => now(),
        ]);
    }

    /** @return array{sent:int,problems:int} */
    public static function run(int $limit): array
    {
        $result = ['sent' => 0, 'problems' => 0];
        $lock = Cache::lock('atelier:crm-sync', self::SECONDS + 120);
        if (!$lock->get()) {
            return $result; // Предыдущий запуск ещё работает.
        }
        try {
            $until = time() + self::SECONDS;
            $ids = DB::table('crm_jobs')->where('state', 'pending')->where('next_at', '<=', now())
                ->orderBy('id')->limit($limit)->pluck('id');
            foreach ($ids as $id) {
                $job = DB::table('crm_jobs')->find($id);
                if (time() >= $until) {
                    break;
                }
                if ($job->state !== 'pending' || self::waits($job)) {
                    continue;
                }
                try {
                    $done = self::send($job);
                } catch (CrmError $e) {
                    self::fail($job, $e);
                    $result['problems']++;
                    if ($e->temporary) {
                        break; // Связь, доступ или лимит: остальные записи получат то же самое.
                    }
                    continue;
                }
                $result[$done ? 'sent' : 'problems']++;
            }
        } finally {
            $lock->release();
        }
        return $result;
    }

    /** Сначала сам заказ, затем статусы строго по порядку. Платежи статусов не ждут, возвраты ждут прежних платежей и возвратов. */
    private static function waits(object $job): bool
    {
        return DB::table('crm_jobs')->where('order_id', $job->order_id)->where('id', '<', $job->id)
            ->where('state', '!=', 'done')
            ->whereIn('kind', match ($job->kind) {
                'status' => ['order', 'status'],
                'refund' => ['order', 'payment', 'refund'],
                default => ['order'],
            })->exists();
    }

    private static function fail(object $job, CrmError $e): void
    {
        $minutes = self::BACKOFF[min($job->attempts, count(self::BACKOFF) - 1)];
        DB::table('crm_jobs')->where('id', $job->id)->update([
            'state' => $e->temporary ? 'pending' : 'failed', 'attempts' => $job->attempts + 1,
            'next_at' => now()->addMinutes($minutes), 'error' => $e->getMessage(),
        ]);
        Log::warning('RetailCRM: '.$job->key.' не передан. '.$e->getMessage());
    }

    /** false — нужен выбор администратора. */
    private static function send(object $job): bool
    {
        $order = DB::table('orders')->find($job->order_id);
        $sent = match ($job->kind) {
            'order' => self::sendOrder($job, $order),
            'status' => self::sendStatus($job, $order),
            'payment' => self::sendPayment($job, $order),
            'refund' => self::sendRefund($job, $order),
            'totals' => self::sendTotals($order),
        };
        if ($sent) {
            DB::table('crm_jobs')->where('id', $job->id)->update([
                'state' => 'done', 'attempts' => $job->attempts + 1, 'error' => null,
                'candidates' => null, 'done_at' => now(),
            ]);
        }
        return $sent;
    }

    private static function site(): string
    {
        return config('atelier.crm.site');
    }

    private static function crmOrder(object $order): ?array
    {
        return Crm::find('v5/orders/'.Crm::ref($order->uuid), ['by' => 'externalId', 'site' => self::site()])['order'] ?? null;
    }

    private static function sendOrder(object $job, object $order): bool
    {
        $existing = self::crmOrder($order);
        if (!$existing) {
            $customer = self::customer($job, $order);
            if (!$customer) {
                return false;
            }
            DB::table('orders')->where('id', $order->id)->update(['crm_customer_id' => $customer]);
            $existing = ['id' => Crm::post('v5/orders/create', [
                'site' => self::site(), 'order' => self::payload($job, $order, $customer),
            ])['id'], 'customer' => ['id' => $customer]];
        }
        DB::table('orders')->where('id', $order->id)->update([
            'crm_order_id' => $existing['id'],
            'crm_customer_id' => $existing['customer']['id'] ?? $order->crm_customer_id,
        ]);
        return true;
    }

    private static function payload(object $job, object $order, int $customer): array
    {
        [$first, $last] = self::name($order->customer);
        $source = DB::table('order_requests')->where('order_id', $order->id)->first();

        return array_filter([
            'externalId' => Crm::ref($order->uuid),
            'number' => 'AT-'.$order->id,
            'orderType' => config('atelier.crm.order_type'),
            'status' => Crm::status($job->value),
            'createdAt' => self::time($order->created_at),
            'customer' => ['id' => $customer],
            'firstName' => $first, 'lastName' => $last,
            'phone' => $order->phone, 'email' => $order->email,
            ...self::money($order),
            'managerComment' => 'Ателье, заказ № '.$order->id.'. Стадии и оплаты меняются только в '.url('/atelier/orders'),
            'source' => $source ? array_filter([
                'source' => $source->utm_source, 'medium' => $source->utm_medium, 'campaign' => $source->utm_campaign,
                'keyword' => $source->utm_term, 'content' => $source->utm_content,
            ]) : null,
        ]);
    }

    private static function money(object $order): array
    {
        return [
            // Услуга без товара каталога: списывать со склада нечего.
            'items' => [[
                'productName' => Workflow::SERVICES[$order->service].': '.$order->garment,
                'initialPrice' => $order->price / 100, 'quantity' => 1,
            ]],
            'delivery' => ['cost' => $order->delivery_price / 100],
        ];
    }

    /** Состав заказа CRM заменяет целиком, поэтому повтор ничего не задваивает. */
    private static function sendTotals(object $order): bool
    {
        Crm::post('v5/orders/'.Crm::ref($order->uuid).'/edit', [
            'by' => 'externalId', 'site' => self::site(), 'order' => self::money($order),
        ]);
        return true;
    }

    /**
     * Возврат. Отрицательных и нулевых сумм CRM не принимает, а «Возвращён» из оплаченного не вычитает. Поэтому
     * оплата уменьшается до остатка, а возврат ложится рядом отдельной записью. Если по платежу вернули всё,
     * «Возвращён» становится сама оплата. Сумма записей всегда равна исходному платежу.
     */
    private static function sendRefund(object $job, object $order): bool
    {
        $refund = DB::table('refunds')->where('uuid', $job->value)->first();
        $payment = DB::table('payments')->where('uuid', $refund->payment_uuid)->first();
        $before = $payment->amount - (int) DB::table('refunds')->where('payment_uuid', $payment->uuid)
            ->where('state', 'succeeded')->where('id', '<', $refund->id)->sum('amount');
        $left = $before - $refund->amount;
        $returned = config('atelier.crm.refund_status');

        if ($left > 0) {
            $existing = self::crmOrder($order)
                ?? throw new CrmError('Заказа нет в RetailCRM: его удалили или сменили внешний ID');
            if (!in_array(Crm::ref($refund->uuid), array_column($existing['payments'] ?? [], 'externalId'), true)) {
                Crm::post('v5/orders/payments/create', ['site' => self::site(), 'payment' => [
                    'externalId' => Crm::ref($refund->uuid),
                    'order' => ['externalId' => Crm::ref($order->uuid)],
                    'amount' => $refund->amount / 100,
                    'type' => config('atelier.crm.payment_type'),
                    'status' => $returned,
                    'paidAt' => self::time($refund->closed_at),
                    'comment' => 'Возврат, расчёт удержания — в карточке ателье',
                ]]);
            }
        }
        Crm::post('v5/orders/payments/'.Crm::ref($payment->uuid).'/edit', [
            'by' => 'externalId', 'site' => self::site(),
            'payment' => $left > 0 ? ['amount' => $left / 100] : ['amount' => $before / 100, 'status' => $returned],
        ]);
        return true;
    }

    private static function sendStatus(object $job, object $order): bool
    {
        Crm::post('v5/orders/'.Crm::ref($order->uuid).'/edit', [
            'by' => 'externalId', 'site' => self::site(), 'order' => ['status' => Crm::status($job->value)],
        ]);
        return true;
    }

    private static function sendPayment(object $job, object $order): bool
    {
        $payment = DB::table('payments')->where('uuid', $job->value)->first();
        $existing = self::crmOrder($order)
            ?? throw new CrmError('Заказа нет в RetailCRM: его удалили или сменили внешний ID');
        foreach ($existing['payments'] ?? [] as $row) {
            if (($row['externalId'] ?? null) === Crm::ref($payment->uuid)) {
                return true; // Уже передан, ответ на прошлую попытку потерялся.
            }
        }
        Crm::post('v5/orders/payments/create', ['site' => self::site(), 'payment' => [
            'externalId' => Crm::ref($payment->uuid),
            'order' => ['externalId' => Crm::ref($order->uuid)],
            'amount' => $payment->amount / 100,
            'type' => config('atelier.crm.payment_type'),
            'status' => config('atelier.crm.payment_status'),
            'paidAt' => self::time($payment->created_at),
        ]]);
        return true;
    }

    /**
     * ID клиентки в CRM: сохранённый у этого заказа или у прежнего заказа с теми же контактами,
     * затем поиск по телефону и почте, затем новая. Если подходят несколько, решает администратор.
     */
    private static function customer(object $job, object $order): ?int
    {
        foreach (self::known($order) as $id) {
            if (Crm::find('v5/customers/'.$id, ['by' => 'id'])) {
                return $id;
            }
        }
        // Создана прошлой попыткой, ответ на которую потерялся.
        $ref = Crm::ref($order->uuid);
        $created = Crm::find('v5/customers/'.$ref, ['by' => 'externalId', 'site' => self::site()]);
        if ($created) {
            return $created['customer']['id'];
        }
        if (!$job->new_customer) {
            $found = self::search($order);
            if (count($found) === 1) {
                return $found[0]['id'];
            }
            if ($found) {
                DB::table('crm_jobs')->where('id', $job->id)->update([
                    'state' => 'choice', 'attempts' => $job->attempts + 1, 'error' => null,
                    'candidates' => json_encode($found, JSON_UNESCAPED_UNICODE),
                ]);
                return null;
            }
        }
        [$first, $last] = self::name($order->customer);
        return Crm::post('v5/customers/create', ['site' => self::site(), 'customer' => array_filter([
            'externalId' => $ref, 'firstName' => $first, 'lastName' => $last,
            'email' => $order->email, 'phones' => [['number' => $order->phone]],
        ])])['id'];
    }

    /** @return list<int> */
    private static function known(object $order): array
    {
        if ($order->crm_customer_id) {
            return [$order->crm_customer_id];
        }
        return DB::table('orders')->whereNotNull('crm_customer_id')->where('email', $order->email)
            ->orderByDesc('id')->get(['phone', 'crm_customer_id'])
            ->filter(fn ($row) => self::phone($row->phone) === self::phone($order->phone))
            ->pluck('crm_customer_id')->unique()->values()->all();
    }

    /** Точные совпадения по телефону или почте. Поиск CRM нестрогий, поэтому ответ сверяем сами. */
    private static function search(object $order): array
    {
        $phone = self::phone($order->phone);
        $phones = fn (array $row) => array_column($row['phones'] ?? [], 'number');
        $sites = config('atelier.crm.customer_sites');
        $query = fn (array $filter) => Crm::get('v5/customers', [
            'limit' => 100, 'page' => 1, 'filter' => $filter + ['sites' => $sites],
        ])['customers'] ?? [];

        // filter[name] ищет по ФИО или телефону; последние 10 цифр не зависят от записи через +7 или 8.
        $rows = array_filter($query(['name' => substr($phone, -10)]),
            fn ($row) => in_array($phone, array_map(self::phone(...), $phones($row)), true));
        if ($order->email) {
            $rows = [...$rows, ...array_filter($query(['email' => $order->email]),
                fn ($row) => ClientCodes::normalize($row['email'] ?? '') === $order->email)];
        }
        return array_values(array_map(fn ($row) => [
            'id' => $row['id'],
            'name' => trim(($row['firstName'] ?? '').' '.($row['lastName'] ?? '')),
            'phones' => $phones($row), 'email' => $row['email'] ?? null,
        ], array_column($rows, null, 'id')));
    }

    /** Телефон одними цифрами; российский номер через 8 или без кода приводится к 7. */
    public static function phone(string $phone): string
    {
        $digits = preg_replace('/\D/', '', $phone);
        return match (true) {
            strlen($digits) === 11 && $digits[0] === '8' => '7'.substr($digits, 1),
            strlen($digits) === 10 => '7'.$digits,
            default => $digits,
        };
    }

    /** «Имя и фамилия» одной строкой: первое слово — имя, остальное — фамилия. */
    private static function name(string $customer): array
    {
        return array_pad(preg_split('/\s+/u', trim($customer), 2), 2, '');
    }

    private static function time(string $utc): string
    {
        return \Illuminate\Support\Carbon::parse($utc, 'UTC')->setTimezone(self::TIMEZONE)->format('Y-m-d H:i:s');
    }

    /** Состояние передачи для карточек администратора, по ID заказа. */
    public static function states(): array
    {
        $jobs = DB::table('crm_jobs')->where('state', '!=', 'done')->orderBy('id')->get()->groupBy('order_id');
        $links = DB::table('orders')->pluck('crm_order_id', 'id');

        return $links->map(function ($crm, $id) use ($jobs) {
            $open = $jobs->get($id, collect());
            $choice = $open->firstWhere('state', 'choice');
            $error = $open->firstWhere('state', 'failed') ?? $open->firstWhere('error', '!==', null);
            return [
                'url' => Crm::link($crm),
                'state' => match (true) {
                    $choice !== null => 'choice',
                    $error !== null => $error->state === 'failed' ? 'failed' : 'retry',
                    $open->isNotEmpty() => 'waiting',
                    default => $crm ? 'sent' : 'none',
                },
                'error' => $error?->error,
                'candidates' => $choice ? json_decode($choice->candidates, true) : [],
            ];
        })->all();
    }
}
