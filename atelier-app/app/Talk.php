<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

/**
 * Согласование: о чём ещё договариваются с клиентом. Правила — в README, «Согласование».
 *
 * Введённое администратором лежит черновиком (draft) в самой заявке или в заказе. Поля заявки и заказа не меняются,
 * пока заказ не передали в работу: клиент и RetailCRM недоговорённого не видят, а история цены остаётся честной.
 */
final class Talk
{
    public const STAGE = 'talk';
    /** «Согласовано, передать в работу»: первую стадию выбирает сервер. */
    public const AGREED = 'agreed';
    /** Без чего заказ не передать в работу, по порядку полей карточки. Те же слова — в resources/draft.ts. */
    private const NEED = [
        'service' => 'услугу', 'garment' => 'изделие', 'due' => 'срок',
        'customer' => 'имя клиента', 'phone' => 'телефон', 'price' => 'стоимость',
    ];
    private const MONEY = ['price', 'deposit'];

    private static function rules(): array
    {
        return [
            'customer' => ['string', 'max:120'],
            'phone' => ['string', 'regex:/^\+?[\d ()-]{7,24}$/D', 'regex:/^(?:\D*\d){7,15}\D*$/D'],
            'email' => ['email', 'max:255'],
            'no_telegram' => ['boolean'],
            'telegram' => array_slice(Telegram::RULES, 2),
            'service' => ['string', Rule::in(array_keys(Workflow::SERVICES))],
            'garment' => ['string', 'max:150'],
            'due' => ['date_format:Y-m-d'],
            'price' => array_slice(OrderController::MONEY, 1),
            'deposit' => array_slice(OrderController::MONEY, 1),
        ];
    }

    /** Все поля сразу, обязательные заполнены: заказ, который не нужно согласовывать. */
    public static function full(Request $request): array
    {
        return self::clean($request->validate(collect(self::rules())
            ->map(fn ($rules, $key) => [isset(self::NEED[$key]) ? 'required' : 'nullable', ...$rules])->all()));
    }

    private static function clean(array $fields): array
    {
        foreach (self::MONEY as $key) {
            if (isset($fields[$key])) {
                $fields[$key] = OrderController::kopecks($fields[$key]);
            }
        }
        if (isset($fields['email'])) {
            $fields['email'] = ClientCodes::normalize($fields['email']);
        }
        if (isset($fields['telegram'])) {
            $fields['telegram'] = Telegram::nick($fields['telegram']);
        }
        return $fields;
    }

    /**
     * Присланные поля: верные — для черновика, по остальным ошибки. Одно неверное поле не мешает сохранить другие.
     *
     * @return array{array<string,mixed>,array<string,string>}
     */
    public static function sift(Request $request): array
    {
        $rules = array_map(fn ($rules) => ['nullable', ...$rules], self::rules());
        $check = Validator::make($request->only(array_keys($rules)), $rules);
        $errors = array_map(fn ($list) => $list[0], $check->errors()->toArray());
        return [self::clean(array_diff_key($check->getData(), $errors)), $errors];
    }

    /** Записать поля в черновик. Вызывается в транзакции с заблокированной строкой. */
    public static function save(string $table, object $row, array $fields): void
    {
        DB::table($table)->where('id', $row->id)->update(['draft' => self::json($fields + self::draft($row))]);
    }

    private static function draft(object $row): array
    {
        return $row->draft ? json_decode($row->draft, true) : [];
    }

    private static function json(array $fields): string
    {
        return json_encode($fields, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }

    /** Поля заявки или заказа вместе с введённым на согласовании. Незаполненное — null. */
    public static function fields(object $row): array
    {
        $due = $row->due ?? $row->desired_date ?? null;
        $fields = self::draft($row) + [
            'customer' => $row->customer ?: null, 'phone' => $row->phone ?: null, 'email' => $row->email,
            'no_telegram' => (bool) $row->no_telegram, 'telegram' => $row->telegram, 'service' => $row->service ?: null, 'garment' => $row->garment ?: null,
            'due' => $due ? substr($due, 0, 10) : null,
            'price' => ($row->price ?? 0) ?: null, 'deposit' => ($row->deposit ?? 0) ?: null,
        ];
        $fields['no_telegram'] = (bool) $fields['no_telegram'];
        if ($fields['no_telegram']) {
            $fields['telegram'] = null;
        }
        // Первый этап — половина стоимости, пока администратор не задал его сам. У ремонта этапов нет.
        if ($fields['service'] === 'repair') {
            $fields['deposit'] = null;
        } elseif ($fields['price'] !== null && !self::whole($row)) {
            $fields['deposit'] ??= (int) round($fields['price'] / 2);
        }
        return $fields;
    }

    /** Прежний заказ на пошив без этапов: после оплаты делить его уже поздно. */
    private static function whole(object $row): bool
    {
        return ($row->price ?? 0) > 0 && $row->service !== 'repair' && $row->deposit === 0;
    }

    /** Заказ на согласовании таким, каким он станет, если передать его сейчас. */
    public static function preview(object $order): object
    {
        $fields = self::fields($order);
        return (object) ([...$fields, 'price' => $fields['price'] ?? 0, 'deposit' => $fields['deposit'] ?? 0] + (array) $order);
    }

    /** @return list<string> чего не хватает, чтобы передать заказ в работу */
    public static function missing(array $fields): array
    {
        return array_keys(array_filter(self::NEED, fn ($key) => ($fields[$key] ?? null) === null, ARRAY_FILTER_USE_KEY));
    }

    /** «Укажите стоимость»; null — всё заполнено. */
    public static function lacks(array $fields): ?string
    {
        $missing = self::missing($fields);
        return $missing ? 'Укажите '.self::NEED[$missing[0]] : null;
    }

    /** Заказ в стадии «Согласование». Мастер его не видит, в RetailCRM и клиенту он не уходит. */
    public static function create(array $fields, int $by, array $extra = []): object
    {
        $id = DB::table('orders')->insertGetId($extra + [
            'uuid' => Str::uuid()->toString(), 'customer' => '', 'phone' => '', 'garment' => '', 'service' => '',
            'price' => 0, 'deposit' => 0, 'stage' => self::STAGE, 'draft' => self::json($fields),
            'created_by' => $by, 'created_at' => now(),
        ]);
        return Orders::lock($id);
    }

    /** Заказ хотя бы раз передавали в работу: до этого у него нет цены. */
    public static function agreed(object $order): bool
    {
        return $order->price > 0;
    }

    /**
     * Согласовано: заказ получает всё, о чём договорились, и встаёт в первую стадию. Оплаченное раньше учитывается.
     * Вызывается в транзакции с заблокированным заказом в стадии «Согласование».
     */
    public static function agree(object $order, int $by): void
    {
        $fields = self::fields($order);
        if ($lacks = self::lacks($fields)) {
            Orders::reject(self::missing($fields)[0], $lacks);
        }
        $first = !self::agreed($order);
        $repair = $fields['service'] === 'repair';
        $paid = Billing::paid($order->id);
        if ($paid > 0 && $repair !== ($order->service === 'repair')) {
            Orders::reject('service', 'После оплаты пошив не меняется на ремонт и обратно');
        }
        $retitled = [$order->service, $order->garment] !== [$fields['service'], $fields['garment']];
        [$price, $deposit] = [$fields['price'], $fields['deposit'] ?? 0];
        $set = [
            'customer' => $fields['customer'], 'phone' => $fields['phone'], 'garment' => $fields['garment'],
            'service' => $fields['service'], 'due' => $fields['due'],
            'no_telegram' => $fields['no_telegram'], 'telegram' => $fields['telegram'],
            // Вещь в ремонт ещё нужно получить от клиента.
            'inbound_state' => $repair ? ($order->service === 'repair' ? $order->inbound_state : 'waiting') : null,
            'draft' => null,
        ];
        DB::table('orders')->where('id', $order->id)->update($set);
        foreach ($set as $key => $value) {
            $order->{$key} = $value;
        }
        Orders::setEmail($order, $fields['email'], $by, !$first);
        if ($first) {
            Billing::checkStages($order->service, $price, $deposit);
            DB::table('orders')->where('id', $order->id)->update(['price' => $price, 'deposit' => $deposit]);
            [$order->price, $order->deposit] = [$price, $deposit];
        } else {
            if ($retitled && [$order->price, $order->deposit] === [$price, $deposit]) {
                CrmSync::totals($order->id); // С новой ценой название уйдёт само.
            }
            Billing::reprice($order, $price, $deposit, $by);
        }

        $stage = Billing::unprepaid($order, $paid) ? 'prepay' : 'work';
        if ($first) {
            Orders::created($order, $stage, $by);
        } else {
            Orders::move($order, $stage, $by);
            Notices::overdue($order->id);
        }
    }
}
