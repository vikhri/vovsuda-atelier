<?php

namespace App;

/**
 * Виды услуг и стадии заказа.
 *
 * Стадии и переводы согласованы в #65, таблица — в README. Заявка и её согласование — до заказа
 * (RequestController), завершённые — после: это отметка о выдаче или отмена.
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

    /** Стадии, в которых назначают примерку. */
    public const FITTING = ['work', 'fitting'];

    /** Пошив начинается с предоплаты, у ремонта её нет. */
    public static function first(string $service): string
    {
        return $service === 'repair' ? 'work' : 'prepay';
    }

    /**
     * Куда сотрудник может перевести заказ. Исключения решает администратор: начать без предоплаты,
     * сдать пошив без единой примерки, выставить счёт с доставкой.
     *
     * @param object $order   заказ с ценами и способом получения
     * @param int $paid       сколько оплачено
     * @param iterable $meetings примерки заказа
     * @return list<string>
     */
    public static function moves(object $order, int $paid, iterable $meetings, bool $admin): array
    {
        $fitted = collect($meetings)->contains('status', 'held');
        $pending = Orders::pending($meetings) !== null;
        $ready = $admin || $fitted || $order->service === 'repair';
        $delivery = $order->handover_method === 'delivery';
        $pay = !$pending && ($delivery ? $admin : Billing::balance($order, $paid) > 0);

        return array_keys(array_filter(match ($order->stage) {
            'prepay' => ['work' => $admin],
            'work' => ['prepay' => $admin && !$pending && Billing::unprepaid($order, $paid), 'fitting' => true, 'ready' => $ready],
            'fitting' => ['work' => true, 'ready' => $ready],
            'ready' => ['work' => true, 'fitting' => true, 'payment' => $pay],
            'payment' => ['work' => true, 'ready' => true],
        }));
    }
}
