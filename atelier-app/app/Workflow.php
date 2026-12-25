<?php

namespace App;

/**
 * Виды услуг и стадии заказа.
 *
 * Стадии согласованы в #65, переводы — в #65 и #67, таблица — в README. До них — заявка (RequestController)
 * и согласование (Talk), после — «Завершённые»: это отметка о выдаче или отмена.
 * Что происходит при переводе само (счёт, отзыв счёта), — в Orders::move.
 */
final class Workflow
{
    public const SERVICES = [
        'pattern' => 'Пошив по готовым лекалам',
        'custom' => 'Разработка и пошив новой модели',
        'repair' => 'Ремонт и подгонка',
    ];

    public const STAGES = [
        'prepay' => 'Ожидает предоплаты',
        'work' => 'В работе',
        'fitting' => 'Ожидается примерка',
        'ready' => 'Готово к выдаче',
        'payment' => 'Ожидает финальной оплаты',
    ];

    /** Стадии до #65: остались только в истории прежних заказов. */
    public const PAST = [
        'sewing' => 'В пошиве',
        'fixes' => 'Вносим правки',
        'finishing' => 'Финальная отделка',
    ];

    /** Колонка «Завершённые»: не стадия, а отметка о выдаче или отмена. */
    public const DONE = 'done';

    /** Стадии, в которых назначают примерку. */
    public const FITTING = ['work', 'fitting'];

    /**
     * Куда мастер может перевести заказ. Начать без предоплаты, сдать пошив без единой примерки и выставить счёт
     * с доставкой может только администратор.
     *
     * @param object $order   заказ с ценами и способом получения
     * @param int $paid       сколько оплачено
     * @param iterable $meetings примерки заказа
     * @return list<string>
     */
    public static function moves(object $order, int $paid, iterable $meetings): array
    {
        $ready = $order->service === 'repair' || collect($meetings)->contains('status', 'held');
        $pay = Orders::pending($meetings) === null && $order->handover_method !== 'delivery' && Billing::balance($order, $paid) > 0;

        return array_keys(array_filter(match ($order->stage) {
            'work' => ['fitting' => true, 'ready' => $ready],
            'fitting' => ['work' => true, 'ready' => $ready],
            'ready' => ['work' => true, 'fitting' => true, 'payment' => $pay],
            'payment' => ['work' => true, 'ready' => true],
            default => [],
        }));
    }

    /**
     * Почему администратор не может перевести заказ в эту колонку; null — может. Останавливают только деньги.
     *
     * @param object $order заказ, на согласовании — вместе с черновиком, см. Talk::preview
     * @param array{paid:int,paying:bool,refunded:bool,receipted:bool} $money см. Billing::facts
     */
    public static function block(object $order, string $to, array $money): ?string
    {
        $closed = Orders::closed($order);
        return match (true) {
            $to !== self::DONE && $money['receipted'] => 'По заказу уже ушёл чек «полный расчёт». Оформите новый заказ',
            $to !== self::DONE && $money['refunded'] => 'По заказу уже был возврат. Оформите новый заказ',
            $money['paying'] && ($order->stage === 'payment' || in_array($to, ['payment', Talk::STAGE, self::DONE], true)) => Billing::PAYING,
            $closed && $order->stage === Talk::STAGE && isset(self::STAGES[$to]) && ($lacks = Talk::lacks(Talk::fields($order)))
                => $lacks.': сначала верните заказ в «Согласование»',
            $to === 'prepay' => self::prepaid($order, $money['paid']),
            $to === 'payment' && $order->price > 0 && $order->handover_method !== 'delivery' && Billing::balance($order, $money['paid']) <= 0
                => 'Доплачивать нечего: изделие можно отдать в стадии «'.self::STAGES['ready'].'»',
            default => null,
        };
    }

    /** Почему предоплату ждать незачем; null — её ждут. */
    public static function prepaid(object $order, int $paid): ?string
    {
        return match (true) {
            $order->service === 'repair' => 'У ремонта нет предоплаты: его оплачивают целиком, когда вещь готова',
            $order->price > 0 && !Billing::unprepaid($order, $paid) => $paid > 0 ? 'Предоплата уже получена' : 'У этого заказа нет предоплаты',
            default => null,
        };
    }

    /**
     * Все колонки, кроме нынешней: куда можно и почему нельзя.
     *
     * @return array{moves:list<string>,blocks:array<string,string>}
     */
    public static function targets(object $order, array $money): array
    {
        $result = ['moves' => [], 'blocks' => []];
        foreach ([Talk::STAGE, ...array_keys(self::STAGES), self::DONE] as $to) {
            if ($to === Orders::place($order)) {
                continue;
            }
            if ($why = self::block($order, $to, $money)) {
                $result['blocks'][$to] = $why;
            } else {
                $result['moves'][] = $to;
            }
        }
        return $result;
    }
}
