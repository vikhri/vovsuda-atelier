<?php

namespace App;

use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Счета и оплаты через ЮKassa. Правила согласованы в #10 и #11, описание — в README, «Оплата».
 *
 * Счёт выставляет администратор, у заказа открыт не больше чем один. Платёж записывается только
 * по ответу самой ЮKassa: уведомление и возврат клиентки на сайт — лишь повод её спросить.
 */
final class Billing
{
    public const KINDS = [
        'stage1' => 'Этап 1: материалы, лекала и раскрой',
        'stage2' => 'Этап 2: сборка, примерки и отделка',
        'full' => 'Оплата заказа',
        'rest' => 'Остаток стоимости',
        'delivery' => 'Доставка',
    ];
    /** Клиентка ещё может заплатить по этой попытке. */
    private const LIVE = ['new', 'pending'];
    public const PAYING = 'Оплата уже начата. Подождите: незавершённый платёж закроется сам примерно через час';
    /** ЮKassa не принимает платежи меньше рубля. */
    public const MIN = 100;

    /** Пошив и разработка идут двумя этапами. Старые заказы без предоплаты оплачиваются целиком. */
    public static function staged(object $order): bool
    {
        return $order->service !== 'repair' && $order->deposit > 0 && $order->deposit < $order->price;
    }

    public static function paid(int $order): int
    {
        return (int) DB::table('payments')->where('order_id', $order)->sum('amount');
    }

    /** Сколько из оплаченного пришлось на доставку. */
    public static function deliveryPaid(int $order): int
    {
        return (int) DB::table('invoices')->where('order_id', $order)->where('state', 'paid')->sum('delivery');
    }

    /** Меньше этого цена доставки не бывает: столько за неё уже заплатили. У прежних ручных оплат это всё сверх стоимости. */
    public static function deliveryFloor(object $order, int $paid, int $deliveryPaid): int
    {
        return max(0, $deliveryPaid, $paid - $order->price);
    }

    public static function balance(object $order, int $paid): int
    {
        return $order->price + $order->delivery_price - $paid;
    }

    /** Первый этап пошива ещё не оплачен. */
    public static function unprepaid(object $order, int $paid): bool
    {
        return self::staged($order) && $paid < $order->deposit;
    }

    /** Отдать изделие можно после полной оплаты или отмены заказа. */
    public static function settled(object $order, ?int $paid = null): bool
    {
        return $order->cancelled_at !== null || self::balance($order, $paid ?? self::paid($order->id)) <= 0;
    }

    public static function open(int $order): ?object
    {
        return DB::table('invoices')->where('order_id', $order)->where('state', 'open')->first();
    }

    /** Действующая попытка оплатить счёт. */
    public static function live(int $invoice): ?object
    {
        return DB::table('payment_attempts')->where('invoice_id', $invoice)->whereIn('state', self::LIVE)->first();
    }

    /**
     * Какой счёт выставить следующим. Первый этап — пока он не оплачен, остальное — только в «Ожидает финальной
     * оплаты», когда клиент посмотрел изделие. Не оплаченный к этому времени первый этап входит в тот же счёт.
     *
     * @param int $deliveryPaid сколько из оплаченного — доставка
     * @param int $delivery цена доставки, которая войдёт в последний счёт
     * @return array{kind:?string,amount:int,delivery:int,reason:?string}
     */
    public static function next(object $order, int $paid, int $deliveryPaid, int $delivery): array
    {
        $none = ['kind' => null, 'amount' => 0, 'delivery' => 0, 'reason' => null];
        if ($order->cancelled_at !== null || $order->stage === Talk::STAGE) {
            return $none;
        }
        $final = $order->stage === 'payment';
        if (!$final && $order->stage !== 'ready' && self::unprepaid($order, $paid)) {
            return ['kind' => 'stage1', 'amount' => $order->deposit - $paid] + $none;
        }
        $left = $order->price + $delivery - $paid;
        if ($left <= 0) {
            return $none;
        }
        if (!$final) {
            return ['reason' => 'Счёт на '.($paid > 0 ? 'остаток' : 'всю стоимость').' уйдёт сам в стадии «'.Workflow::STAGES['payment'].'»'] + $none;
        }
        $workPaid = $paid - $deliveryPaid;
        $work = min($left, max(0, $order->price - $workPaid));
        return [
            'kind' => match (true) {
                $work === 0 => 'delivery',
                $workPaid === 0 => 'full',
                self::staged($order) && $workPaid === $order->deposit => 'stage2',
                // Стоимость выросла, когда часть этой работы уже оплачена.
                default => 'rest',
            },
            'amount' => $left, 'delivery' => $left - $work, 'reason' => null,
        ];
    }

    /**
     * Что предложить администратору: счёт без доставки или причина, почему его нет.
     *
     * @return array{kind:string,work:int}|array{reason:string}|null
     */
    public static function offer(object $order, int $paid, int $deliveryPaid): ?array
    {
        $next = self::next($order, $paid, $deliveryPaid, self::deliveryFloor($order, $paid, $deliveryPaid));
        return match (true) {
            $next['kind'] !== null => ['kind' => $next['kind'], 'work' => $next['amount']],
            $next['reason'] !== null => ['reason' => $next['reason']],
            !Orders::closed($order) && $order->stage === 'payment' && $order->handover_method === 'delivery' => ['kind' => 'delivery', 'work' => 0],
            default => null,
        };
    }

    /**
     * Записать счёт из next(). Вызывается в транзакции с заблокированным заказом.
     *
     * @param ?object $old отозванный счёт, вместо которого уходит этот
     */
    public static function issue(object $order, array $next, int $by, ?object $old = null): void
    {
        $invoice = DB::table('invoices')->insertGetId([
            'order_id' => $order->id, 'kind' => $next['kind'], 'amount' => $next['amount'], 'delivery' => $next['delivery'],
            'state' => 'open', 'created_by' => $by, 'created_at' => now(),
        ]);
        $same = $old && $old->kind === $next['kind'] && $old->amount === $next['amount'] && $old->delivery === $next['delivery'];
        self::payLink($order);
        Notices::invoice($order->id, $invoice, $same ? $old->id : null);
    }

    /** Ссылка на оплату без входа: у заказа с открытым счётом она есть всегда. Меняется вместе с почтой, см. Orders::setEmail. */
    private static function payLink(object $order): void
    {
        if ($order->pay_token === null) {
            $order->pay_token = PayLinkController::token();
            DB::table('orders')->where('id', $order->id)->update(['pay_token' => $order->pay_token]);
        }
    }

    /**
     * Счёт, который уходит сам: в стадиях оплаты у заказа должен быть открытый счёт. Без почты его не показать клиенту,
     * поэтому он уйдёт, когда почту укажут.
     *
     * @param ?object $old счёт, который только что отозвали из-за новой цены
     */
    public static function auto(object $order, int $by, ?object $old = null): void
    {
        if (!in_array($order->stage, ['prepay', 'payment'], true) || $order->email === null
            || Orders::closed($order) || self::open($order->id)) {
            return;
        }
        $paid = self::paid($order->id);
        $deliveryPaid = self::deliveryPaid($order->id);
        $next = self::next($order, $paid, $deliveryPaid,
            max($order->delivery_price, self::deliveryFloor($order, $paid, $deliveryPaid)));
        if ($next['kind'] && $next['amount'] >= self::MIN) {
            self::issue($order, $next, $by, $old);
        }
    }

    /**
     * Новая стоимость и цена первого этапа. Неоплаченный счёт отзывается, вместо него сразу уходит новый: у него другой
     * номер, поэтому со старой страницы кабинета клиент не заплатит прежнюю сумму и не согласится с прежними условиями.
     * Вызывается в транзакции с заблокированным заказом.
     */
    public static function reprice(object $order, int $price, int $deposit, int $by): void
    {
        if ($order->price === $price && $order->deposit === $deposit) {
            return;
        }
        if (Orders::closed($order)) {
            Orders::reject('price', 'Заказ выдан или отменён, стоимость не меняется');
        }
        self::ensureIdle($order->id, 'price');
        $paid = self::paid($order->id);
        if ($paid === 0) {
            self::checkStages($order->service, $price, $deposit);
        } else {
            self::checkPaid($order, $price, $deposit, $paid - self::deliveryPaid($order->id));
        }

        $old = self::open($order->id);
        self::revoke($order->id);
        DB::table('orders')->where('id', $order->id)->update(['price' => $price, 'deposit' => $deposit]);
        DB::table('order_price_changes')->insert([
            'order_id' => $order->id, 'from_price' => $order->price, 'to_price' => $price,
            'from_deposit' => $order->deposit, 'to_deposit' => $deposit, 'created_by' => $by, 'created_at' => now(),
        ]);
        CrmSync::totals($order->id);
        $order->price = $price;
        $order->deposit = $deposit;

        if ($old?->kind === 'stage1' && self::unprepaid($order, $paid)) {
            // Счёт на первый этап остаётся открытым и у заказа, который начали без предоплаты.
            self::issue($order, ['kind' => 'stage1', 'amount' => $deposit - $paid, 'delivery' => 0], $by, $old);
        } else {
            self::auto($order, $by, $old);
        }
    }

    /** Оплаченная часть не меняется: на неё уже есть платёж и чек. */
    private static function checkPaid(object $order, int $price, int $deposit, int $workPaid): void
    {
        if ($deposit !== $order->deposit) {
            Orders::reject('deposit', 'Первый этап уже оплачен, его сумма не меняется. Обновите страницу');
        }
        if ($price < $workPaid) {
            Orders::reject('price', 'Уже оплачено '.Terms::money($workPaid).'. Стоимость не может быть меньше');
        }
        if ($price > $workPaid && $price - $workPaid < self::MIN) {
            Orders::reject('price', 'Уже оплачено '.Terms::money($workPaid).'. Остаток должен быть не меньше 1 ₽');
        }
    }

    /** Цена доставки в заказе. Уже оплаченная доставка в нём остаётся. */
    public static function setDelivery(object $order, int $delivery): void
    {
        if ($order->delivery_price !== $delivery) {
            DB::table('orders')->where('id', $order->id)->update(['delivery_price' => $delivery]);
            $order->delivery_price = $delivery;
            CrmSync::totals($order->id);
        }
    }

    /**
     * Счета, начатые оплаты, согласия и отмены сразу для всех заказов страницы: число запросов не зависит от числа заказов.
     *
     * @return callable(int): array{invoice:?object,attempt:?object,terms:\Illuminate\Support\Collection,cancel:?object,deliveryPaid:int,refunds:\Illuminate\Support\Collection,receipts:\Illuminate\Support\Collection}
     */
    public static function load(iterable $orders): callable
    {
        $ids = collect($orders)->pluck('id');
        $invoices = DB::table('invoices')->whereIn('order_id', $ids)->where('state', 'open')->get()->keyBy('order_id');
        $attempts = DB::table('payment_attempts')->whereIn('invoice_id', $invoices->pluck('id'))
            ->whereIn('state', self::LIVE)->get()->keyBy('invoice_id');
        $terms = DB::table('order_terms')->whereIn('order_id', $ids)->orderByDesc('id')->get()->groupBy('order_id');
        $cancels = DB::table('order_cancellations')
            ->join('employees', 'employees.id', '=', 'order_cancellations.created_by')
            ->whereIn('order_id', $ids)->whereNull('reverted_at')
            ->get(['order_id', 'reason', 'employees.email as author', 'order_cancellations.created_at'])->keyBy('order_id');

        $deliveryPaid = DB::table('invoices')->whereIn('order_id', $ids)->where('state', 'paid')
            ->groupBy('order_id')->selectRaw('order_id, sum(delivery) as total')->pluck('total', 'order_id');
        $refunds = Refunds::load($ids);
        $receipts = Receipts::load($ids);

        return fn (int $id) => [
            'invoice' => $invoice = $invoices->get($id), 'attempt' => $invoice ? $attempts->get($invoice->id) : null,
            'terms' => $terms->get($id, collect()), 'cancel' => $cancels->get($id),
            'deliveryPaid' => (int) $deliveryPaid->get($id, 0),
            'refunds' => $refunds->get($id, collect()), 'receipts' => $receipts->get($id, collect()),
        ];
    }

    /**
     * Что из денег мешает администратору перевести заказ, см. Workflow::block.
     *
     * @param array $loaded заказ из load()
     * @return array{paid:int,paying:bool,refunded:bool,receipted:bool}
     */
    public static function facts(array $loaded, int $paid): array
    {
        return [
            'paid' => $paid, 'paying' => $loaded['attempt'] !== null,
            'refunded' => $loaded['refunds']->contains(fn ($r) => $r->returned > 0 || $r->state === 'waiting'),
            'receipted' => $loaded['receipts']->contains(Receipts::closed(...)),
        ];
    }

    /** Расчёты для карточки администратора. */
    public static function view(object $order, iterable $payments, array $loaded): array
    {
        $paid = (int) collect($payments)->sum('amount');
        ['invoice' => $invoice, 'attempt' => $attempt, 'terms' => $terms, 'cancel' => $cancel, 'refunds' => $refunds] = $loaded;

        return [
            'price' => $order->price, 'deposit' => $order->deposit, 'delivery' => $order->delivery_price,
            'staged' => self::staged($order), 'paid' => $paid, 'balance' => self::balance($order, $paid),
            'payments' => collect($payments)->map(fn ($p) => [
                'uuid' => $p->uuid, 'amount' => $p->amount, 'created_at' => $p->created_at,
                'manual' => $p->yookassa_id === null,
            ])->values(),
            'invoice' => $invoice ? [
                'id' => $invoice->id, 'kind' => $invoice->kind, 'amount' => $invoice->amount,
                'delivery' => $invoice->delivery, 'created_at' => $invoice->created_at,
                'paying' => $attempt !== null,
            ] : null,
            'offer' => $invoice ? null : self::offer($order, $paid, $loaded['deliveryPaid']),
            'terms_at' => Terms::accepted($order, $terms),
            'cancel' => $cancel ? ['reason' => $cancel->reason, 'author' => $cancel->author, 'created_at' => $cancel->created_at] : null,
            'can_cancel' => !Orders::closed($order),
            'refunds' => $refunds->map(fn ($r) => array_diff_key((array) $r, ['order_id' => 0]))->values(),
            'refundable' => Refunds::available($order, $payments, $refunds),
            'receipts' => $loaded['receipts']->map(fn ($r) => array_diff_key((array) $r, ['order_id' => 0, 'attempted_at' => 0]))->values(),
        ];
    }

    /** Счёт и условия для кабинета клиентки. */
    public static function clientView(object $order, array $loaded): array
    {
        ['invoice' => $invoice, 'attempt' => $attempt, 'terms' => $terms, 'refunds' => $refunds] = $loaded;
        return [
            'delivery' => $order->delivery_price, 'split' => self::staged($order),
            'cancelled' => $order->cancelled_at !== null,
            // Отклонённый возврат для клиентки ещё в работе: его повторит администратор.
            'refunds' => $refunds->map(fn ($r) => [
                'amount' => $r->amount, 'withheld' => $r->withheld, 'reason' => $r->reason,
                'done' => $r->state === 'done', 'created_at' => $r->created_at,
            ])->values(),
            'invoice' => $invoice ? [
                'id' => $invoice->id, 'title' => self::KINDS[$invoice->kind], 'amount' => $invoice->amount,
                'delivery' => $invoice->kind === 'delivery' ? 0 : $invoice->delivery,
                'started' => $attempt?->state === 'pending',
            ] : null,
            'terms' => Terms::text($order), 'terms_at' => Terms::accepted($order, $terms),
        ];
    }

    /** Цена этапов: у пошива оба платные, у ремонта этапов нет. */
    public static function checkStages(string $service, int $price, int $deposit): void
    {
        if ($price < self::MIN) {
            Orders::reject('price', 'Стоимость не меньше 1 ₽');
        }
        if ($service !== 'repair' && ($deposit < self::MIN || $price - $deposit < self::MIN)) {
            Orders::reject('deposit', 'Первый этап должен быть дешевле всего заказа, каждый этап не меньше 1 ₽');
        }
    }

    public static function revoke(int $order): void
    {
        DB::table('invoices')->where('order_id', $order)->where('state', 'open')
            ->update(['state' => 'revoked', 'closed_at' => now()]);
    }

    /** Начатую оплату ЮKassa отменить не даёт, поэтому счёт под ней не отзывается и заказ не отменяется. */
    public static function ensureIdle(int $order, string $field): void
    {
        $invoice = self::open($order);
        if ($invoice && self::live($invoice->id)) {
            Orders::reject($field, self::PAYING);
        }
    }

    /**
     * Попытка оплаты открытого счёта: действующая или новая.
     * Вызывается в транзакции с заблокированным заказом.
     */
    private static function attempt(object $order, object $invoice, bool $link): object
    {
        $live = self::live($invoice->id);
        if (!$live) {
            DB::table('payment_attempts')->insert([
                'uuid' => $uuid = Str::uuid()->toString(), 'invoice_id' => $invoice->id,
                'amount' => $invoice->amount, 'state' => 'new', 'created_at' => now(),
                'receipt' => Receipts::prepayment($order, $invoice),
                // Адрес запоминаем: повтор с тем же ключом ЮKassa принимает только с тем же содержимым.
                'back' => $link ? PayLinkController::path($order->pay_token).'?itog=1' : '/atelier/oplata?zakaz='.$order->pay_token,
            ]);
            $live = DB::table('payment_attempts')->where('uuid', $uuid)->first();
        }
        return $live;
    }

    /**
     * Адрес страницы оплаты; null — счёт уже оплачен.
     *
     * @param callable $guard проверки в транзакции: получает заблокированный заказ, возвращает открытый счёт
     * @param bool $link платят по ссылке из письма: вернуться нужно на её страницу, а не в кабинет
     * @throws YookassaError
     */
    public static function pay(int $order, callable $guard, bool $link): ?string
    {
        // Второй круг — когда прежняя попытка в ЮKassa уже отменена и нужна новая.
        for ($i = 0; $i < 2; $i++) {
            [$attempt, $invoice] = DB::transaction(function () use ($order, $guard, $link) {
                $invoice = $guard($locked = Orders::lock($order));
                return [self::attempt($locked, $invoice, $link), $invoice];
            });
            // Повтор запроса, ответ на который потерялся, идёт с тем же ключом и вернёт тот же платёж.
            $state = self::apply($attempt->uuid, $attempt->yookassa_id
                ? Yookassa::payment($attempt->yookassa_id)
                : Yookassa::create($attempt->uuid, $attempt->amount,
                    "Ателье, заказ № $order. ".self::KINDS[$invoice->kind], url($attempt->back ?? '/atelier/oplata'),
                    $attempt->receipt ? json_decode($attempt->receipt, true) : null));
            if ($state === 'pending') {
                return DB::table('payment_attempts')->where('uuid', $attempt->uuid)->value('url');
            }
            if ($state === 'succeeded') {
                return null;
            }
        }
        throw new YookassaError('ЮKassa сразу отменила платёж');
    }

    /** Спросить у ЮKassa, чем закончилась попытка. */
    public static function refresh(object $attempt): string
    {
        return self::apply($attempt->uuid, Yookassa::payment($attempt->yookassa_id));
    }

    /** Записать ответ ЮKassa. Повтор с тем же ответом ничего не меняет. */
    private static function apply(string $uuid, array $payment): string
    {
        $order = DB::table('payment_attempts')->join('invoices', 'invoices.id', '=', 'invoice_id')
            ->where('uuid', $uuid)->value('order_id');

        return DB::transaction(function () use ($uuid, $payment, $order) {
            Orders::lock($order);
            $attempt = DB::table('payment_attempts')->where('uuid', $uuid)->first();
            if (!in_array($attempt->state, self::LIVE, true)) {
                return $attempt->state;
            }
            if (($payment['metadata']['attempt'] ?? null) !== $uuid || ($payment['test'] ?? null) !== true
                || ($payment['amount']['currency'] ?? null) !== 'RUB'
                || ($payment['amount']['value'] ?? null) !== Yookassa::value($attempt->amount)) {
                throw new YookassaError("Ответ ЮKassa не совпадает с попыткой оплаты $uuid");
            }
            $set = fn (array $fields) => DB::table('payment_attempts')->where('uuid', $uuid)
                ->update(['yookassa_id' => $payment['id']] + $fields);

            if ($payment['status'] === 'succeeded') {
                $set(['state' => 'succeeded', 'closed_at' => now()]);
                DB::table('invoices')->where('id', $attempt->invoice_id)->update(['state' => 'paid', 'closed_at' => now()]);
                DB::table('payments')->insert([
                    'uuid' => $uuid, 'order_id' => $order, 'amount' => $attempt->amount,
                    'invoice_id' => $attempt->invoice_id, 'yookassa_id' => $payment['id'],
                    'created_at' => Carbon::parse($payment['captured_at'] ?? 'now')->utc()->toDateTimeString(),
                ]);
                CrmSync::payment($order, $uuid);
                Receipts::paid($order, $attempt, $payment);
                Bell::add('payment', $order, Orders::prepaid($order));
                return 'succeeded';
            }
            if ($payment['status'] === 'canceled') {
                $set(['state' => 'canceled', 'closed_at' => now(),
                    'reason' => mb_substr((string) ($payment['cancellation_details']['reason'] ?? ''), 0, 100)]);
                return 'canceled';
            }
            $url = $payment['confirmation']['confirmation_url'] ?? $attempt->url;
            if (!$url) {
                throw new YookassaError('ЮKassa не вернула адрес страницы оплаты');
            }
            $set(['state' => 'pending', 'url' => $url]);
            return 'pending';
        });
    }

    /**
     * Проверить незавершённые попытки: на случай, если уведомление не дошло, а клиентка закрыла страницу.
     *
     * @return array{paid:int,problems:int}
     */
    public static function run(int $limit): array
    {
        $result = ['paid' => 0, 'problems' => 0];
        // Адрес оплаты по таким попыткам никто не получил, заплатить по ним нельзя.
        DB::table('payment_attempts')->where('state', 'new')->where('created_at', '<', now()->subHour())
            ->update(['state' => 'canceled', 'reason' => 'not_created', 'closed_at' => now()]);
        foreach (DB::table('payment_attempts')->where('state', 'pending')->orderBy('created_at')->limit($limit)->get() as $attempt) {
            try {
                $result['paid'] += self::refresh($attempt) === 'succeeded' ? 1 : 0;
            } catch (YookassaError $e) {
                $result['problems']++;
                Log::warning('ЮKassa: '.$e->getMessage());
            }
        }
        return $result;
    }
}
