<?php

namespace App;

use Illuminate\Support\Facades\DB;

/**
 * Условия заказа с этапами, которые клиентка подтверждает до первой оплаты: в кабинете или по ссылке из письма.
 * Текст согласован в #11, меняется только после согласования. У ремонта условий нет.
 */
final class Terms
{
    public static function text(object $order): ?string
    {
        if (!Billing::staged($order)) {
            return null;
        }
        [$all, $first, $second] = array_map(self::money(...),
            [$order->price, $order->deposit, $order->price - $order->deposit]);

        return <<<TEXT
            Стоимость {$all}, включая ткань. Работа состоит из двух этапов:
            1. Материалы, лекала и раскрой: {$first}, оплата до начала работы.
            2. Сборка, примерки и отделка: {$second}, оплата до выдачи или отправки.

            Доставка оплачивается отдельно, вместе со вторым этапом.

            Если вы отмените заказ
            — До начала работы, если ткань не куплена, вернём всю сумму.
            — Во время первого этапа вернём оплату за вычетом материалов и сделанной работы и пришлём расчёт.
            — После первого этапа его стоимость не возвращается. За второй этап вернём оплату за вычетом сделанного, а если он не оплачен, платить не нужно.
            — Ткань, стоимость которой мы удержали, отдадим вам.

            Возврат занимает до 10 дней.
            TEXT;
    }

    /**
     * Когда клиентка согласилась с нынешним текстом; null — ещё нет.
     *
     * @param ?\Illuminate\Support\Collection $accepted согласия по заказу, если они уже загружены
     */
    public static function accepted(object $order, ?\Illuminate\Support\Collection $accepted = null): ?string
    {
        $accepted ??= DB::table('order_terms')->where('order_id', $order->id)->orderByDesc('id')->get();
        return $accepted->isEmpty() ? null : $accepted->firstWhere('text', self::text($order))?->created_at;
    }

    /** @param bool $link согласие дано по ссылке из письма, а не после входа по коду */
    public static function accept(object $order, bool $link): void
    {
        if (self::accepted($order) === null) {
            DB::table('order_terms')->insert([
                'order_id' => $order->id, 'text' => self::text($order), 'email' => $order->email,
                'via' => $link ? 'link' : 'code', 'created_at' => now(),
            ]);
        }
    }

    public static function money(int $kopecks): string
    {
        return number_format($kopecks / 100, $kopecks % 100 ? 2 : 0, ',', "\u{a0}")."\u{a0}₽";
    }
}
