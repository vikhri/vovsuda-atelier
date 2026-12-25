<?php

namespace App;

use Illuminate\Support\Carbon;

/** Тексты служебных писем. Меняются только после согласования, список событий — в README, «Уведомления». */
final class NoticeTexts
{
    public const ADDRESS = 'Семёновский переулок, 19, 3-й этаж, м. Семёновская';
    public const HOURS = 'пн–пт с 10:00 до 19:00, по предварительной записи';
    public const PHONE = '+7 916 793-52-08';

    /** @return array{0:string,1:list<string>} тема и абзацы */
    public static function request(int $id): array
    {
        // Почту в форме может указать кто угодно, поэтому введённых в форму слов в письме нет.
        return ["Заявка № $id принята", [
            "Мы получили вашу заявку № $id. Позвоним, чтобы обсудить детали, сроки и стоимость.",
            "Заявка уже видна в кабинете, а когда оформим заказ, он появится там же:\n".self::cabinet(),
            'Для входа укажите эту почту, код придёт письмом.',
        ]];
    }

    /** @param ?object $invoice открытый счёт: у пошива первый счёт приходит вместе с письмом о заказе */
    public static function order(object $order, ?object $invoice): array
    {
        return ["Заказ № $order->id оформлен", array_values(array_filter([
            "Мы оформили заказ № $order->id: $order->garment. Планируемая дата выдачи — ".self::date($order->due).'.',
            $order->inbound_state === 'waiting' ? 'Ждём вашу вещь в ателье: '.self::ADDRESS.', '.self::HOURS.'. Записаться: '.self::PHONE.'.' : null,
            $invoice ? 'Чтобы мы начали работу, оплатите первый этап: '.Terms::money($invoice->amount).". Входить в кабинет не нужно:\n".self::payment($order) : null,
            "Стоимость, оплаты и примерки видны в кабинете:\n".self::cabinet(),
            'Для входа укажите эту почту, код придёт письмом.',
        ]))];
    }

    public static function proposed(object $order, object $meeting): array
    {
        return ['Примерка '.self::when($meeting).': подтвердите время', [
            "Приглашаем на примерку по заказу № $order->id ($order->garment): ".self::when($meeting, true).'.',
            'Адрес: '.self::ADDRESS.'.',
            "Подтвердите время или попросите перенос в кабинете:\n".self::cabinet(),
        ]];
    }

    public static function moved(object $order, object $meeting): array
    {
        return ['Новое время примерки: '.self::when($meeting), [
            "Предлагаем новое время примерки по заказу № $order->id ($order->garment): ".self::when($meeting, true).'. Прежнее время больше не действует.',
            'Адрес: '.self::ADDRESS.'.',
            "Подтвердите время или попросите перенос в кабинете:\n".self::cabinet(),
        ]];
    }

    public static function confirmed(object $order, object $meeting): array
    {
        return ['Примерка подтверждена: '.self::when($meeting), [
            "Ждём вас на примерку по заказу № $order->id ($order->garment): ".self::when($meeting, true).'.',
            'Адрес: '.self::ADDRESS.'.',
            "Если не получается прийти, попросите перенос в кабинете:\n".self::cabinet(),
        ]];
    }

    public static function reminder(object $order, object $meeting): array
    {
        return ['Завтра примерка в '.substr($meeting->starts_at, 11, 5), [
            "Напоминаем о примерке по заказу № $order->id ($order->garment): ".self::when($meeting, true).'.',
            'Адрес: '.self::ADDRESS.'.',
            "Если не получается прийти, попросите перенос в кабинете:\n".self::cabinet(),
        ]];
    }

    /** Сначала клиент смотрит изделие, потом платит. */
    public static function ready(object $order, int $balance): array
    {
        $delivery = $order->handover_method === 'delivery';

        return ["Заказ № $order->id готов", array_values(array_filter([
            "Ваш заказ № $order->id ($order->garment) готов.",
            $delivery ? 'Посчитаем доставку и пришлём счёт.'
                : 'Приходите посмотреть и забрать: '.self::ADDRESS.', '.self::HOURS.'. Записаться: '.self::PHONE.'.',
            !$delivery && $balance > 0 ? 'Остаток '.Terms::money($balance).' оплатите, когда всё проверите.' : null,
            "Заказ виден в кабинете:\n".self::cabinet(),
        ]))];
    }

    public static function unready(object $order): array
    {
        return ["Заказ № $order->id: нужна доработка", [
            "Мы писали, что заказ № $order->id ($order->garment) готов, но нашли, что в нём нужно поправить. Выдачу пока откладываем.",
            'Напишем, когда всё будет готово. Извините за задержку.',
        ]];
    }

    public static function sent(object $order): array
    {
        return ["Заказ № $order->id передан в доставку", [
            "Мы передали заказ № $order->id ($order->garment) в доставку.",
        ]];
    }

    public static function invoice(object $order, object $invoice): array
    {
        $for = ['stage1' => 'этап 1', 'stage2' => 'этап 2', 'full' => 'вся стоимость', 'rest' => 'остаток стоимости', 'delivery' => 'доставка'][$invoice->kind]
            .($invoice->delivery > 0 && $invoice->kind !== 'delivery' ? ' и доставка' : '');

        return ["Счёт по заказу № $order->id", [
            "Мы выставили счёт по заказу № $order->id ($order->garment): ".Terms::money($invoice->amount).", $for.",
            "Оплатить можно по ссылке, входить в кабинет не нужно:\n".self::payment($order),
        ]];
    }

    /**
     * @param int $total возвращено по заказу всего
     * @param int $told о какой сумме клиентке уже писали
     * @param object $decision последнее решение о возврате: удержание и его расчёт
     */
    public static function refund(object $order, int $total, int $told, object $decision): array
    {
        $sum = $told > 0 ? 'ещё '.Terms::money($total - $told).', всего '.Terms::money($total).'. Деньги придут' : Terms::money($total).'. Они придут';

        return ["Возврат по заказу № $order->id", [
            "Заказ № $order->id ($order->garment) отменён, мы вернули $sum тем же способом, которым вы платили. Возврат занимает до 10 дней, срок зависит от банка.",
            $decision->withheld > 0
                ? 'Удержали '.Terms::money($decision->withheld).'. Расчёт: '.rtrim(trim($decision->reason), '.').'.'
                : 'Из оплаты ничего не удержали.',
            "Возврат виден в кабинете:\n".self::cabinet(),
            'Если есть вопросы по расчёту, пожалуйста, позвоните нам: '.self::PHONE.'.',
        ]];
    }

    /** Команде ателье: без имени и контактов клиентки. */
    public static function reschedule(object $order, object $meeting, ?string $wish): array
    {
        return ["Заказ № $order->id: просят перенести примерку", [
            "Клиент просит перенести примерку по заказу № $order->id: ".self::when($meeting, true).'.',
            'Пожелание: '.($wish ?: 'не указано'),
            "Предложить новое время:\n".url('/atelier/orders/'.$order->id),
        ]];
    }

    /** Администраторам: без имени, контактов и слов из формы, она открыта всем. */
    public static function lead(int $id): array
    {
        return ["Новая заявка № $id", [
            "Поступила новая заявка № $id. Позвоните клиенту, чтобы обсудить детали.",
            "Открыть заявку:\n".url('/atelier/requests/'.$id),
        ]];
    }

    /** @param list<string> $paragraphs */
    public static function letter(array $paragraphs, bool $team): string
    {
        return implode("\n\n", $team ? $paragraphs : ['Здравствуйте!', ...$paragraphs, "-- \nАтелье VOVSUDA"]);
    }

    /** Страница оплаты этого заказа, без входа. */
    private static function payment(object $order): string
    {
        return url(PayLinkController::path($order->pay_token));
    }

    private static function cabinet(): string
    {
        return url('/atelier/kabinet');
    }

    private static function date(string $date): string
    {
        return Carbon::parse($date)->locale('ru')->isoFormat('D MMMM YYYY');
    }

    /** Время встречи хранится местным, пересчёт не нужен. */
    private static function when(object $meeting, bool $weekday = false): string
    {
        return Carbon::parse($meeting->starts_at)->locale('ru')->isoFormat(($weekday ? 'dddd, ' : '').'D MMMM, HH:mm');
    }
}
