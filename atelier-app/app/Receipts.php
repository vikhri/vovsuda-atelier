<?php

namespace App;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Чеки 54-ФЗ: ЮKassa передаёт их в онлайн-кассу. По умолчанию выключены. Правила — в README, «Чеки».
 *
 * Чек предоплаты уходит вместе с платежом, чек частичного возврата — вместе с возвратом. Закрывающий чек
 * «полный расчёт» приложение отправляет само после выдачи. Чек есть только у платежей, созданных
 * при включённых чеках: у них в payment_attempts.receipt лежит то, что ушло в ЮKassa.
 */
final class Receipts
{
    /** Системы налогообложения, возможные у ООО: общая, УСН «доходы», УСН «доходы минус расходы». */
    private const TAX = [1, 2, 3];
    /** Код НДС полного расчёта => код для предоплаты (расчётная ставка): без НДС, 5%, 7%, 22%. */
    private const VAT = [1 => 1, 7 => 9, 8 => 10, 11 => 12];
    /** Минут до закрывающего чека: ошибочную отметку о выдаче успевают отменить. */
    private const DELAY = 10;
    /** Дольше суток ЮKassa ответа кассы не ждёт. */
    private const HOURS = 24;
    /** new — закрывающий чек ещё не принят ЮKassa, pending — регистрируется. */
    private const LIVE = ['new', 'pending'];

    /** Настройки. Включённые чеки без налогового режима или НДС — ошибка при запуске, а не чек наугад. */
    public static function config(string $on, string $tax, string $vat): ?array
    {
        if ($on === '' || $on === 'off') {
            return null;
        }
        if ($on !== 'on') {
            throw new \RuntimeException('RECEIPTS must be on or off.');
        }
        if (!ctype_digit($tax) || !in_array((int) $tax, self::TAX, true)) {
            throw new \RuntimeException('RECEIPTS=on requires RECEIPT_TAX_SYSTEM: '.implode(', ', self::TAX).'.');
        }
        if (!ctype_digit($vat) || !isset(self::VAT[(int) $vat])) {
            throw new \RuntimeException('RECEIPTS=on requires RECEIPT_VAT_CODE: '.implode(', ', array_keys(self::VAT)).'.');
        }
        return ['tax' => (int) $tax, 'vat' => (int) $vat];
    }

    public static function enabled(): bool
    {
        return (bool) config('atelier.receipts');
    }

    /** Чек «предоплата 100%» к новому платежу; null — чеки выключены. */
    public static function prepayment(object $order, object $invoice): ?string
    {
        if (!self::enabled()) {
            return null;
        }
        $service = Workflow::SERVICES[$order->service];
        $work = in_array($invoice->kind, ['stage1', 'stage2'], true) ? $service.'. '.Billing::KINDS[$invoice->kind] : $service;
        $items = [];
        foreach ([[$work, $invoice->amount - $invoice->delivery], ['Доставка изделия', $invoice->delivery]] as [$title, $amount]) {
            if ($amount > 0) {
                $items[] = [
                    'description' => mb_substr("$title. Заказ № $order->id", 0, 128), 'quantity' => 1, 'measure' => 'piece',
                    'amount' => self::amount($amount), 'vat_code' => self::VAT[config('atelier.receipts.vat')],
                    'payment_mode' => 'full_prepayment', 'payment_subject' => 'service',
                ];
            }
        }
        return self::json([
            'customer' => ['email' => $order->email], 'tax_system_code' => config('atelier.receipts.tax'), 'items' => $items,
        ]);
    }

    /** Платёж прошёл: следить, зарегистрирован ли его чек. */
    public static function paid(int $order, object $attempt, array $payment): void
    {
        if ($attempt->receipt !== null) {
            self::add($order, 'payment', $attempt->uuid, $attempt->amount, self::registration($payment));
        }
    }

    /**
     * Чек к частичному возврату. При возврате платежа целиком ЮKassa берёт данные из платежа, передавать их нельзя.
     * Если закрывающий чек уже ушёл, возвращается полный расчёт, а не предоплата. Сначала возвращается доставка: она последняя в чеке, и по отменённому заказу её не было.
     */
    public static function refund(object $order, string $payment, int $amount): ?string
    {
        $attempt = self::attempt($payment);
        if (!$attempt || $amount === $attempt->amount) {
            return null;
        }
        $closing = DB::table('receipts')->where('payment_uuid', $payment)->where('kind', 'closing')
            ->where('state', '!=', 'failed')->whereNotNull('data')->first(['data', 'amount']);
        $source = json_decode($closing->data ?? $attempt->receipt, true);
        // Закрывающий чек уже не включает то, что вернули до него.
        $skip = self::returned($payment) - ($attempt->amount - ($closing->amount ?? $attempt->amount));
        return self::json([
            'customer' => ['email' => $order->email ?? $source['customer']['email']],
            'tax_system_code' => $source['tax_system_code'], 'items' => self::slice($source['items'], $skip, $amount),
        ]);
    }

    private static function returned(string $payment): int
    {
        return (int) DB::table('refunds')->where('payment_uuid', $payment)->where('state', 'succeeded')->sum('amount');
    }

    /** Строки чека на сумму $take, считая с последней строки и пропустив $skip. */
    private static function slice(array $items, int $skip, int $take): array
    {
        $result = [];
        foreach (array_reverse($items) as $item) {
            $left = self::kopecks($item);
            $skipped = min($skip, $left);
            $part = min($take, $left - $skipped);
            $skip -= $skipped;
            $take -= $part;
            if ($part > 0) {
                array_unshift($result, ['amount' => self::amount($part)] + $item);
            }
        }
        return $result;
    }

    /** Возврат прошёл: следить за его чеком. */
    public static function refunded(int $order, object $refund, array $answer): void
    {
        if (self::attempt($refund->payment_uuid)) {
            self::add($order, 'refund', $refund->payment_uuid, $refund->amount, self::registration($answer), ['refund_id' => $refund->id]);
        }
    }

    /**
     * Расчёт закончен: закрывающий чек на невозвращённую часть каждого платежа, один раз. Вызывается в транзакции
     * с заблокированным заказом: при выдаче, а по отменённому заказу — когда прошёл возврат.
     */
    public static function close(int $order, int $delay = self::DELAY): void
    {
        $payments = DB::table('payments')->join('payment_attempts', 'payment_attempts.uuid', '=', 'payments.uuid')
            ->where('order_id', $order)->whereNotNull('receipt')->orderBy('payments.invoice_id')
            ->whereNotIn('payments.uuid', DB::table('receipts')->where('kind', 'closing')->select('payment_uuid'))
            ->get(['payments.uuid', 'payments.amount']);
        foreach ($payments as $payment) {
            $left = $payment->amount - self::returned($payment->uuid);
            if ($left > 0) {
                self::add($order, 'closing', $payment->uuid, $left, 'new', ['send_at' => now()->addMinutes($delay)]);
            }
        }
    }

    /** Отметку о выдаче отменили или решили вернуть ещё: неотправленные и непрошедшие чеки не нужны. Отправленные остаются. */
    public static function reopen(int $order): void
    {
        DB::table('receipts')->where('order_id', $order)->where('kind', 'closing')
            ->where(fn ($q) => $q->where('state', 'failed')
                ->orWhere(fn ($q) => $q->where('state', 'new')->whereNull('attempted_at')))
            ->delete();
    }

    /** Закрывающий чек отправить заново, у остальных ещё раз спросить ЮKassa: их данные она уже получила. */
    public static function again(int $order, int $id): void
    {
        DB::transaction(function () use ($order, $id) {
            Orders::lock($order);
            $receipt = DB::table('receipts')->where('order_id', $order)->find($id);
            abort_unless($receipt, 404);
            if ($receipt->state !== 'failed') {
                return;
            }
            Log::info("Повтор чека $receipt->uuid, прежний ответ: $receipt->error");
            // attempted_at остаётся: перед новой отправкой приложение поищет прежний чек.
            DB::table('receipts')->where('id', $id)->update(['error' => null, 'closed_at' => null] + ($receipt->kind === 'closing'
                ? ['uuid' => Str::uuid()->toString(), 'state' => 'new', 'yookassa_id' => null, 'data' => null, 'send_at' => now()]
                : ['state' => 'pending']));
        });
    }

    /** Непрошедший чек оформили прямо в кассе: больше его не отправлять и не проверять. */
    public static function manual(int $order, int $id): void
    {
        DB::transaction(function () use ($order, $id) {
            Orders::lock($order);
            $receipt = DB::table('receipts')->where('order_id', $order)->find($id);
            abort_unless($receipt, 404);
            if ($receipt->state === 'failed') {
                Log::info("Чек $receipt->uuid оформлен вручную, ответ ЮKassa: $receipt->error");
                DB::table('receipts')->where('id', $id)->update(['state' => 'manual', 'error' => null, 'closed_at' => now()]);
            }
        });
    }

    /** Отправить закрывающий чек или узнать, зарегистрирован ли чек. Сбой связи оставляет его в работе. */
    public static function process(int $id): string
    {
        $row = self::claim($id);
        if (!$row) {
            return 'skipped';
        }
        $searching = false;
        try {
            $answer = match (true) {
                $row->kind === 'payment' => Yookassa::payment($row->payment),
                $row->kind === 'refund' => Yookassa::refundInfo($row->refund),
                $row->yookassa_id !== null => Yookassa::receipt($row->yookassa_id),
                default => null,
            };
            if (!$answer) {
                // Ответ на прошлую отправку мог потеряться, а ключ ЮKassa помнит только сутки.
                $searching = $row->attempted_at !== null;
                $answer = $searching ? Yookassa::findClosing($row->payment) : null;
                $searching = false;
                $answer ??= Yookassa::close($row->uuid, json_decode($row->data, true));
            }
        } catch (YookassaError $e) {
            Log::warning('ЮKassa: '.$e->getMessage());
            // Окончателен только отказ в создании: ненайденный или непрочитанный чек мог уже пройти.
            $final = $e->final && $row->kind === 'closing' && $row->yookassa_id === null && !$searching;
            self::set($row, ['state' => $final ? 'failed' : $row->state, 'error' => mb_substr($e->getMessage(), 0, 500)]);
            return $final ? 'failed' : 'error';
        }
        $state = $row->kind === 'closing' ? self::state($answer['status']) : self::registration($answer);
        $late = $state === 'pending' && max($row->created_at, $row->send_at) < now()->subHours(self::HOURS)->toDateTimeString();
        $state = $late ? 'failed' : $state;
        self::set($row, [
            'state' => $state, 'closed_at' => $state === 'pending' ? null : now(),
            'error' => match (true) {
                $late => 'Касса не зарегистрировала чек за сутки',
                $state === 'failed' => 'Касса не смогла зарегистрировать чек',
                default => null,
            },
        ] + ($row->kind === 'closing' ? ['yookassa_id' => $answer['id']] : []));
        return $state;
    }

    /** @return array{done:int,problems:int} */
    public static function run(int $limit): array
    {
        $result = ['done' => 0, 'problems' => 0];
        // Давно не проверявшиеся первыми: зависший чек не задерживает остальные.
        $ids = DB::table('receipts')->whereIn('state', self::LIVE)
            ->where(fn ($q) => $q->whereNull('send_at')->orWhere('send_at', '<=', now()))
            ->orderBy('attempted_at')->orderBy('id')->limit($limit)->pluck('id');
        foreach ($ids as $id) {
            $state = self::process($id);
            $result['done'] += $state === 'succeeded' ? 1 : 0;
            $result['problems'] += in_array($state, ['failed', 'error'], true) ? 1 : 0;
        }
        return $result;
    }

    /** @return \Illuminate\Support\Collection<int, \Illuminate\Support\Collection> чеки для карточки, по ID заказа */
    public static function load(iterable $ids): \Illuminate\Support\Collection
    {
        return DB::table('receipts')->whereIn('order_id', $ids)->orderBy('id')
            ->get(['id', 'order_id', 'kind', 'amount', 'state', 'error', 'created_at', 'attempted_at'])->groupBy('order_id');
    }

    /** Это чек «полный расчёт», который уже ушёл в кассу: reopen его не отзовёт. */
    public static function closed(object $receipt): bool
    {
        return $receipt->kind === 'closing' && $receipt->state !== 'failed'
            && ($receipt->state !== 'new' || $receipt->attempted_at !== null);
    }

    /**
     * Взять чек в работу: данные закрывающего чека и отметка о попытке сохраняются до запроса,
     * чтобы повтор был тем же самым, а отмена выдачи знала, что чек мог уйти.
     */
    private static function claim(int $id): ?object
    {
        $order = DB::table('receipts')->where('id', $id)->value('order_id');
        return $order === null ? null : DB::transaction(function () use ($id, $order) {
            $order = Orders::lock($order);
            $row = DB::table('receipts')->find($id);
            if (!$row || !in_array($row->state, self::LIVE, true)) {
                return null;
            }
            $row->payment = DB::table('payments')->where('uuid', $row->payment_uuid)->value('yookassa_id');
            $row->refund = $row->refund_id ? DB::table('refunds')->where('id', $row->refund_id)->value('yookassa_id') : null;
            if ($row->state === 'new') {
                if (!self::enabled() || $row->send_at > now()->toDateTimeString()) {
                    return null;
                }
                $row->data ??= self::closing($order, $row);
            }
            DB::table('receipts')->where('id', $id)->update(['data' => $row->data, 'attempted_at' => now()]);
            return $row;
        });
    }

    /** Чек «полный расчёт» с зачётом предоплаты: те же строки без возвращённого, НДС по ставке на день расчёта. */
    private static function closing(object $order, object $row): string
    {
        $attempt = self::attempt($row->payment_uuid);
        $prepaid = json_decode($attempt->receipt, true);
        return self::json([
            'type' => 'payment', 'payment_id' => $row->payment, 'send' => true,
            'customer' => ['email' => $order->email ?? $prepaid['customer']['email']],
            'tax_system_code' => config('atelier.receipts.tax'),
            'items' => array_map(fn ($item) => ['vat_code' => config('atelier.receipts.vat'), 'payment_mode' => 'full_payment'] + $item,
                self::slice($prepaid['items'], $attempt->amount - $row->amount, $row->amount)),
            'settlements' => [['type' => 'prepayment', 'amount' => self::amount($row->amount)]],
        ]);
    }

    /** Попытка оплаты с чеком; null — платёж создан без чека. */
    private static function attempt(string $payment): ?object
    {
        return DB::table('payment_attempts')->where('uuid', $payment)->whereNotNull('receipt')->first();
    }

    private static function add(int $order, string $kind, string $payment, int $amount, string $state, array $fields = []): void
    {
        DB::table('receipts')->insert($fields + [
            'uuid' => Str::uuid()->toString(), 'order_id' => $order, 'kind' => $kind, 'payment_uuid' => $payment,
            // Отказ в регистрации объяснит ближайшая проверка.
            'amount' => $amount, 'state' => $state === 'failed' ? 'pending' : $state, 'created_at' => now(),
            'closed_at' => $state === 'succeeded' ? now() : null,
        ]);
    }

    /** Пока шёл запрос, чек могли отправить заново: тогда у него другой uuid. */
    private static function set(object $row, array $fields): void
    {
        DB::table('receipts')->where('id', $row->id)->where('uuid', $row->uuid)->whereIn('state', self::LIVE)->update($fields);
    }

    /** Состояние чека, который ушёл вместе с платежом или возвратом. */
    private static function registration(array $answer): string
    {
        return self::state($answer['receipt_registration'] ?? 'pending');
    }

    private static function state(string $status): string
    {
        return match ($status) { 'succeeded' => 'succeeded', 'canceled' => 'failed', default => 'pending' };
    }

    private static function amount(int $kopecks): array
    {
        return ['value' => Yookassa::value($kopecks), 'currency' => 'RUB'];
    }

    private static function kopecks(array $item): int
    {
        return (int) str_replace('.', '', $item['amount']['value']);
    }

    private static function json(array $data): string
    {
        return json_encode($data, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }
}
