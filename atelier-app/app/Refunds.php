<?php

namespace App;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Возвраты через ЮKassa по отменённому заказу. Правила — в README, «Возврат».
 *
 * Администратор вводит удержание, сумму возврата считает приложение. Возврат делится по платежам,
 * начиная с последнего. Деньги считаются возвращёнными только по ответу самой ЮKassa.
 */
final class Refunds
{
    /** Возврат ещё не закончен: ЮKassa не ответила или обрабатывает. */
    private const LIVE = ['new', 'pending'];

    /** Платежи ЮKassa с остатком, который ещё можно вернуть, от последнего к первому. */
    private static function payments(int $order): array
    {
        $taken = DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
            ->where('order_id', $order)->whereIn('state', [...self::LIVE, 'succeeded'])
            ->groupBy('payment_uuid')->selectRaw('payment_uuid, sum(refunds.amount) as total')->pluck('total', 'payment_uuid');

        return DB::table('payments')->where('order_id', $order)->whereNotNull('yookassa_id')
            // Время хранится до секунды, а счета открываются строго по одному.
            ->orderByDesc('invoice_id')->get()
            ->map(fn ($p) => ['uuid' => $p->uuid, 'left' => $p->amount - (int) $taken->get($p->uuid, 0)])
            ->filter(fn ($p) => $p['left'] > 0)->values()->all();
    }

    public static function busy(int $order): bool
    {
        return DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
            ->where('order_id', $order)->whereIn('state', self::LIVE)->exists();
    }

    /** Решение о возврате уже есть: закрывающий чек зависит от него, а не от выдачи. */
    public static function decided(int $order): bool
    {
        return DB::table('refund_requests')->where('order_id', $order)->exists();
    }

    public static function any(int $order): bool
    {
        return DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
            ->where('order_id', $order)->whereIn('state', [...self::LIVE, 'succeeded'])->exists();
    }

    /**
     * Решение о возврате: записывает его и части по платежам. Вызывается в транзакции с заблокированным заказом.
     *
     * @param int $expected остаток, который видел администратор
     * @return list<string> uuid частей, которые нужно отправить
     */
    public static function request(object $order, int $withheld, int $expected, string $reason, int $by): array
    {
        if ($order->cancelled_at === null) {
            Orders::reject('withheld', 'Возврат делается после отмены заказа');
        }
        if (self::busy($order->id)) {
            Orders::reject('withheld', 'Прошлый возврат ещё обрабатывается');
        }
        $payments = self::payments($order->id);
        $total = array_sum(array_column($payments, 'left'));
        if ($total !== $expected) {
            Orders::reject('withheld', 'Сумма изменилась, обновите страницу');
        }
        $left = $total - $withheld;
        if ($left <= 0) {
            Orders::reject('withheld', 'Удержание должно быть меньше оплаченной суммы');
        }
        $parts = [];
        foreach ($payments as $payment) {
            $amount = min($left, $payment['left']);
            $rest = $payment['left'] - $amount;
            if ($amount > 0 && ($amount < Billing::MIN || ($rest > 0 && $rest < Billing::MIN))) {
                Orders::reject('withheld', 'ЮKassa не возвращает и не оставляет по платежу меньше 1 ₽. Измените удержание');
            }
            if ($amount > 0) {
                $parts[] = ['payment_uuid' => $payment['uuid'], 'amount' => $amount,
                    'receipt' => Receipts::refund($order, $payment['uuid'], $amount)];
            }
            $left -= $amount;
        }
        Receipts::reopen($order->id);
        // Несостоявшиеся части прошлого решения заменяет новое.
        DB::table('refunds')->where('state', 'failed')
            ->whereIn('request_id', DB::table('refund_requests')->where('order_id', $order->id)->pluck('id'))
            ->update(['state' => 'dropped']);
        $request = DB::table('refund_requests')->insertGetId([
            'order_id' => $order->id, 'amount' => $total - $withheld, 'withheld' => $withheld,
            'reason' => $reason, 'created_by' => $by, 'created_at' => now(),
        ]);
        return array_map(function ($part) use ($request) {
            DB::table('refunds')->insert($part + [
                'uuid' => $uuid = Str::uuid()->toString(), 'request_id' => $request, 'state' => 'new', 'created_at' => now(),
            ]);
            return $uuid;
        }, $parts);
    }

    /** Повторить часть, которую ЮKassa отклонила. Прежний ключ уже использован, нужен новый. */
    public static function again(int $order, int $id): ?string
    {
        return DB::transaction(function () use ($order, $id) {
            Orders::lock($order);
            $refund = DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
                ->where('order_id', $order)->where('refunds.id', $id)->first(['refunds.*']);
            abort_unless($refund, 404);
            if ($refund->state !== 'failed') {
                return null;
            }
            Log::info("Повтор возврата $refund->uuid, прежний ответ: $refund->error");
            DB::table('refunds')->where('id', $id)->update(['uuid' => $uuid = Str::uuid()->toString(), 'state' => 'new',
                'yookassa_id' => null, 'error' => null, 'attempted_at' => null, 'closed_at' => null]);
            return $uuid;
        });
    }

    /** Отправить возврат или узнать его итог. Сбой связи оставляет его в работе, повторит atelier:payments. */
    public static function process(string $uuid): string
    {
        $refund = DB::table('refunds')->where('uuid', $uuid)->first();
        if (!$refund || !in_array($refund->state, self::LIVE, true)) {
            return $refund->state ?? 'dropped';
        }
        $payment = DB::table('payments')->where('uuid', $refund->payment_uuid)->value('yookassa_id');
        $searching = false;
        try {
            if ($refund->yookassa_id) {
                return self::apply($uuid, $payment, Yookassa::refundInfo($refund->yookassa_id));
            }
            // Ответ на прошлую попытку мог потеряться. Ключ ЮKassa помнит только сутки, поэтому сначала ищем сам возврат.
            $searching = $refund->attempted_at !== null;
            $found = $searching ? Yookassa::findRefund($payment, $uuid) : null;
            $searching = false;
            DB::table('refunds')->where('uuid', $uuid)->update(['attempted_at' => now()]);
            return self::apply($uuid, $payment, $found
                ?? Yookassa::refund($uuid, $payment, $refund->amount, "Ателье, возврат по платежу $refund->payment_uuid",
                    $refund->receipt ? json_decode($refund->receipt, true) : null));
        } catch (YookassaError $e) {
            Log::warning('ЮKassa: '.$e->getMessage());
            // Окончателен только отказ в создании. Если не удалось найти или прочитать возврат, он мог уже пройти.
            $final = $e->final && !$refund->yookassa_id && !$searching;
            DB::table('refunds')->where('uuid', $uuid)->whereIn('state', self::LIVE)->update([
                'state' => $final ? 'failed' : $refund->state, 'error' => mb_substr($e->getMessage(), 0, 500),
            ]);
            return $final ? 'failed' : 'error';
        }
    }

    /** Записать ответ ЮKassa. Повтор с тем же ответом ничего не меняет. */
    private static function apply(string $uuid, string $payment, array $answer): string
    {
        $order = DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
            ->where('uuid', $uuid)->value('order_id');

        return DB::transaction(function () use ($uuid, $payment, $answer, $order) {
            Orders::lock($order);
            $refund = DB::table('refunds')->where('uuid', $uuid)->first();
            if (!in_array($refund->state, self::LIVE, true)) {
                return $refund->state;
            }
            if (($answer['payment_id'] ?? null) !== $payment || ($answer['metadata']['refund'] ?? null) !== $uuid
                || ($answer['amount']['value'] ?? null) !== Yookassa::value($refund->amount)) {
                throw new YookassaError("Ответ ЮKassa не совпадает с возвратом $uuid");
            }
            $state = match ($answer['status']) {
                'succeeded' => 'succeeded', 'canceled' => 'failed', default => 'pending',
            };
            DB::table('refunds')->where('uuid', $uuid)->update([
                'state' => $state, 'yookassa_id' => $answer['id'],
                'error' => $state === 'failed' ? 'ЮKassa отменила возврат: '
                    .mb_substr((string) ($answer['cancellation_details']['reason'] ?? 'без причины'), 0, 100) : null,
                'closed_at' => $state === 'pending' ? null : now(),
            ]);
            if ($state === 'succeeded') {
                CrmSync::refund($order, $uuid);
                Receipts::refunded($order, $refund, $answer);
                if (self::total($order) !== null) {
                    Receipts::close($order, 0); // Вернули всё, что решили: остальное удержано.
                }
                Notices::refund($order);
            }
            return $state;
        });
    }

    /** Сколько вернули по заказу, строкой для журнала писем; null — какая-то часть возврата ещё не закончена. */
    public static function total(int $order): ?string
    {
        $parts = DB::table('refunds')->join('refund_requests', 'refund_requests.id', '=', 'request_id')
            ->where('order_id', $order)->where('state', '!=', 'dropped')->get(['refunds.amount', 'state']);
        return $parts->isNotEmpty() && $parts->every(fn ($part) => $part->state === 'succeeded') ? (string) $parts->sum('amount') : null;
    }

    /** Последнее решение: его удержание — всё, что осталось у ателье. */
    public static function decision(int $order): object
    {
        return DB::table('refund_requests')->where('order_id', $order)->orderByDesc('id')->first(['withheld', 'reason']);
    }

    /** @return array{done:int,problems:int} */
    public static function run(int $limit): array
    {
        $result = ['done' => 0, 'problems' => 0];
        // Если тот же возврат сейчас отправляет запрос администратора, ключ один и второго возврата не будет.
        $uuids = DB::table('refunds')->whereIn('state', self::LIVE)->orderBy('id')->limit($limit)->pluck('uuid');
        foreach ($uuids as $uuid) {
            $state = self::process($uuid);
            $result['done'] += $state === 'succeeded' ? 1 : 0;
            $result['problems'] += in_array($state, ['failed', 'error'], true) ? 1 : 0;
        }
        return $result;
    }

    /**
     * Решения о возврате по заказам, для карточки и кабинета.
     *
     * @return \Illuminate\Support\Collection<int, \Illuminate\Support\Collection> по ID заказа
     */
    public static function load(iterable $ids): \Illuminate\Support\Collection
    {
        $requests = DB::table('refund_requests')->join('employees', 'employees.id', '=', 'refund_requests.created_by')
            ->whereIn('order_id', $ids)->orderBy('refund_requests.id')
            ->get(['refund_requests.*', 'employees.email as author']);
        $parts = DB::table('refunds')->whereIn('request_id', $requests->pluck('id'))->where('state', '!=', 'dropped')
            ->orderBy('id')->get()->groupBy('request_id');

        return $requests->map(function ($request) use ($parts) {
            $own = $parts->get($request->id, collect());
            return (object) [
                'order_id' => $request->order_id, 'withheld' => $request->withheld, 'reason' => $request->reason,
                'author' => $request->author, 'created_at' => $request->created_at,
                'amount' => (int) $own->sum('amount'), 'returned' => (int) $own->where('state', 'succeeded')->sum('amount'),
                'state' => match (true) {
                    $own->contains('state', 'failed') => 'failed',
                    $own->contains(fn ($part) => $part->state !== 'succeeded') => 'waiting',
                    default => 'done',
                },
                'failed' => $own->where('state', 'failed')->map(fn ($part) => [
                    'id' => $part->id, 'amount' => $part->amount, 'error' => $part->error,
                ])->values(),
            ];
        })->filter(fn ($request) => $request->amount > 0)->groupBy('order_id');
    }

    /** Сколько ещё можно вернуть; null — возврат сейчас недоступен. */
    public static function available(object $order, iterable $payments, iterable $requests): ?int
    {
        $requests = collect($requests);
        if ($order->cancelled_at === null || !Yookassa::enabled() || $requests->contains('state', 'waiting')) {
            return null;
        }
        // Часть, которую ЮKassa отклонила, снова доступна для возврата.
        $kept = $requests->sum(fn ($r) => $r->amount - collect($r->failed)->sum('amount'));
        $left = collect($payments)->whereNotNull('yookassa_id')->sum('amount') - $kept;
        return $left > 0 ? (int) $left : null;
    }
}
