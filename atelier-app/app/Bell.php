<?php

namespace App;

use Illuminate\Support\Facades\DB;

/**
 * Уведомления сотрудникам: колокольчик в шапке. Кому о чём сообщаем — в README, «Колокольчик».
 *
 * Событие записывается в одной транзакции с изменением. Кто его увидит, решается при чтении: своё не показываем,
 * а мастеру — только заказы, которые ему видны (Orders::for), без заявок, согласования и оплат.
 */
final class Bell
{
    /** Строк в списке. */
    private const LIMIT = 20;
    /** Событий, из которых он собирается: повторы об одном заказе занимают одну строку. */
    private const DEPTH = 200;
    /** Чем закончился заказ: на доске это колонка «Завершённые». */
    private const DONE = ['cancelled' => 'Заказ отменён', 'issued' => 'Изделие выдано', 'delivered' => 'Изделие доставлено'];

    /**
     * @param string $kind request, order (впервые передан в работу), stage, payment, meeting или message
     * @param ?string $value стадия или ответ о примерке
     * @param ?int $by сотрудник; без него — клиент или программа
     */
    public static function add(string $kind, ?int $order, ?string $value = null, ?int $by = null, ?int $request = null): void
    {
        DB::table('staff_events')->insert([
            'kind' => $kind, 'value' => $value, 'order_id' => $order, 'request_id' => $request,
            'created_by' => $by, 'created_at' => now(),
        ]);
    }

    /** Номер последнего события. По нему страница узнаёт, что её доска старше списка. */
    public static function last(): int
    {
        return (int) DB::table('staff_events')->max('id');
    }

    /**
     * Последние события для сотрудника. orders — сколько заказов он видит: по этому числу страница узнаёт,
     * что заказ появился или пропал с доски без события, например вернулся в согласование.
     *
     * @param bool $read список открыт: всё, что в нём есть, теперь прочитано
     * @return array{events:list<array<string,mixed>>,unread:int,orders:int}
     */
    public static function view(Employee $me, bool $read = false): array
    {
        // Сначала отметка, потом список: событие, которое появится между ними, останется непрочитанным.
        $last = self::last();
        $seen = $me->events_seen ?? $last;
        if ($me->events_seen !== $last && ($read || $me->events_seen === null)) {
            $me->forceFill(['events_seen' => $last])->save();
        }

        $visible = fn () => Orders::for($me);
        $rows = DB::table('staff_events')
            ->where(fn ($q) => $q->whereNull('created_by')->orWhere('created_by', '!=', $me->id))
            ->when($me->isAdmin(), fn ($q) => $q->where('kind', '!=', 'order')
                // Стадию без сотрудника меняет только оплата, а о ней есть своё событие.
                ->whereNot(fn ($q) => $q->where('kind', 'stage')->whereNull('created_by')))
            ->when(!$me->isAdmin(), fn ($q) => $q->whereIn('kind', ['order', 'stage', 'meeting', 'message'])
                ->whereNot(fn ($q) => $q->where('kind', 'stage')->where('value', Talk::STAGE))
                ->whereIn('order_id', $visible()->select('id')))
            ->orderByDesc('id')->limit(self::DEPTH)->get()
            ->unique(fn ($row) => implode(':', [$row->kind, $row->order_id, $row->request_id]));
        $shown = $rows->take(self::LIMIT);
        $orders = $visible()->whereIn('id', $shown->pluck('order_id')->filter())->get()->keyBy('id');
        $requests = DB::table('order_requests')->whereIn('id', $shown->pluck('request_id')->filter())->get()->keyBy('id');

        return [
            'events' => $shown->map(function ($row) use ($orders, $requests, $seen) {
                $fields = Talk::fields($row->order_id ? $orders[$row->order_id] : $requests[$row->request_id]);
                return [
                    'id' => $row->id, 'text' => self::text($row), 'fresh' => $row->id > $seen, 'at' => $row->created_at,
                    'garment' => $fields['garment'], 'customer' => $fields['customer'],
                    'url' => '/atelier/'.($row->order_id ? 'orders/'.$row->order_id : 'requests/'.$row->request_id),
                ];
            })->values()->all(),
            'unread' => $read ? 0 : $rows->where('id', '>', $seen)->count(),
            'orders' => $visible()->count(),
        ];
    }

    private static function text(object $event): string
    {
        $stage = fn () => '«'.([Talk::STAGE => 'Согласование'] + Workflow::STAGES)[$event->value].'»';
        return match ($event->kind) {
            'request' => 'Новая заявка',
            'order' => 'Новый заказ',
            'stage' => self::DONE[$event->value] ?? 'Новая стадия: '.$stage(),
            'payment' => 'Оплата получена'.($event->value ? ', стадия '.$stage() : ''),
            'meeting' => $event->value === 'confirmed' ? 'Примерка подтверждена' : 'Просят перенести примерку',
            'message' => 'Новое сообщение',
        };
    }
}
