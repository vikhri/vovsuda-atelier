<?php

namespace App;

use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mime\Exception\RfcComplianceException;

/**
 * Служебные уведомления письмом. Правила — в README, «Уведомления», тексты — в NoticeTexts.
 *
 * В очередь попадает не готовое письмо, а повод: «у заказа сменился статус», «у встречи что-то изменилось».
 * Что писать, atelier:notify решает при отправке по текущему состоянию и по прошлому письму о том же.
 * Поэтому исправленная сразу ошибка письма не даёт, а тот же публичный статус не приходит дважды.
 */
final class Notices
{
    /** Уведомления для журнала в карточке. */
    public const TITLES = [
        'request' => 'Заявка принята', 'order' => 'Заказ оформлен',
        'proposed' => 'Предложено время примерки', 'moved' => 'Новое время примерки',
        'confirmed' => 'Примерка подтверждена', 'reminder' => 'Напоминание о примерке',
        'ready' => 'Заказ готов', 'unready' => 'Нужна доработка', 'sent' => 'Передан в доставку',
        'invoice' => 'Выставлен счёт', 'refund' => 'Возврат оплаты', 'reschedule' => 'Команде: просят перенос',
        'lead' => 'Команде: новая заявка',
    ];
    /** Минуты на исправление ошибочной отметки до письма. */
    private const STATUS_DELAY = 10;
    private const MEETING_DELAY = 2;
    private const INVOICE_DELAY = 2;
    /** Минуты до следующей попытки, дальше — раз в час, всего не больше ATTEMPTS. */
    private const BACKOFF = [1, 5, 15, 60];
    private const ATTEMPTS = 10;
    /** Писем о заявках на одну почту в сутки: форма открыта всем. */
    private const REQUESTS_PER_DAY = 3;
    /** И писем о заявках администраторам, по той же причине. Дальше заявки видны на доске и в колокольчике. */
    private const LEADS_PER_DAY = 20;
    /** Напоминание накануне, с этого часа. */
    private const REMIND_FROM = 10;
    private const SECONDS = 240;
    private const TIMEZONE = 'Europe/Moscow';

    public static function request(int $id): void
    {
        self::add('request:'.$id, null, $id);
        self::add('lead:'.$id, null, $id);
    }

    /** @param bool $billed первый счёт уйдёт в этом же письме: пауза, чтобы успеть его отозвать */
    public static function order(int $id, bool $billed): void
    {
        self::add('order:'.$id, $id, null, $billed ? self::INVOICE_DELAY : 0);
    }

    /** Письмо о заказе не ушло: заказ успели вернуть в согласование. Теперь его передали в работу снова. */
    public static function overdue(int $id): void
    {
        $last = DB::table('notices')->where('key', 'order:'.$id)->orderByDesc('id')->first(['state', 'text']);
        if ($last && $last->state === 'skipped' && $last->text === null) {
            self::order($id, false);
        }
    }

    /** Сменилась стадия, отметка выдачи или входящей вещи. */
    public static function status(int $order): void
    {
        self::add('status:'.$order, $order, null, self::STATUS_DELAY);
    }

    /** Сменилось состояние или время встречи. */
    public static function meeting(int $order, int $meeting): void
    {
        self::add('meeting:'.$meeting, $order, null, self::MEETING_DELAY);
    }

    /**
     * Выставлен счёт. Отозванный или оплаченный до отправки письма не даёт.
     *
     * @param ?int $same отозванный счёт с той же суммой, вместо которого ушёл этот: дошло письмо о нём, второе не нужно
     */
    public static function invoice(int $order, int $invoice, ?int $same = null): void
    {
        $state = fn (string $key) => DB::table('notices')->where('key', $key)->orderByDesc('id')->value('state');
        // О первом счёте пошива говорит письмо о заказе.
        if ($same && ($state('invoice:'.$same) ?? $state('order:'.$order)) === 'sent') {
            return;
        }
        if (DB::table('notices')->where('key', 'order:'.$order)->where('state', 'pending')->exists()) {
            return; // О счёте скажет письмо о заказе, оно ещё не ушло.
        }
        self::add('invoice:'.$invoice, $order, null, self::INVOICE_DELAY);
    }

    /** ЮKassa вернула деньги. Пока другие части возврата не закончены, письма нет: сумма ещё не итоговая. */
    public static function refund(int $order): void
    {
        self::add('refund:'.$order, $order);
    }

    /** Клиентка попросила перенос в кабинете: письмо администраторам. */
    public static function reschedule(int $order, int $meeting): void
    {
        self::add('team:'.$meeting, $order);
    }

    /** Повод уже ждёт отправки или не ушёл — срок сдвигается, второй записи нет. */
    private static function add(string $key, ?int $order, ?int $request = null, int $delay = 0): void
    {
        $next = ['state' => 'pending', 'next_at' => now()->addMinutes($delay), 'attempts' => 0,
            'error' => null, 'text' => null, 'recipient' => null];
        $open = DB::table('notices')->where('key', $key)->whereIn('state', ['pending', 'failed'])->update($next);
        if (!$open) {
            DB::table('notices')->insert($next + [
                'key' => $key, 'order_id' => $order, 'request_id' => $request, 'created_at' => now(),
            ]);
        }
    }

    /** @return array{sent:int,problems:int} */
    public static function run(int $limit): array
    {
        $result = ['sent' => 0, 'problems' => 0];
        $lock = Cache::lock('atelier:notify', self::SECONDS + 120);
        if (!$lock->get()) {
            return $result; // Предыдущий запуск ещё работает.
        }
        try {
            // Прошлый запуск оборвался посреди отправки: сами не повторяем, решает администратор.
            DB::table('notices')->where('state', 'sending')->update([
                'state' => 'failed', 'error' => 'Отправка прервалась. Неизвестно, ушло ли письмо',
            ]);
            self::remind();
            $until = time() + self::SECONDS;
            $ids = DB::table('notices')->where('state', 'pending')->where('next_at', '<=', now())
                ->orderBy('id')->limit($limit)->pluck('id');
            foreach ($ids as $id) {
                if (time() >= $until) {
                    break;
                }
                $state = self::process($id);
                if ($state === 'sent') {
                    $result['sent']++;
                } elseif ($state === 'pending' || $state === 'failed') {
                    $result['problems']++;
                }
                if ($state === 'pending') {
                    break; // Почта не работает: остальные письма получат то же самое.
                }
            }
        } finally {
            $lock->release();
        }
        return $result;
    }

    /** Подтверждённые встречи завтрашнего дня. Подтвердили сегодня — письмо об этом только что ушло. */
    private static function remind(): void
    {
        $local = now()->setTimezone(self::TIMEZONE);
        if ($local->hour < self::REMIND_FROM) {
            return;
        }
        $tomorrow = $local->copy()->addDay()->toDateString();
        $today = $local->copy()->startOfDay()->utc();
        $meetings = DB::table('order_meetings')->where('status', 'confirmed')
            ->whereNotIn('order_id', DB::table('orders')->where('stage', Talk::STAGE)->select('id'))
            ->whereBetween('starts_at', [$tomorrow.' 00:00', $tomorrow.' 23:59:59'])->get();
        foreach ($meetings as $meeting) {
            $key = 'reminder:'.$meeting->id.':'.substr($meeting->starts_at, 0, 16);
            $fresh = DB::table('order_meeting_changes')->where('meeting_id', $meeting->id)
                ->where('to_status', 'confirmed')->where('created_at', '>=', $today)->exists();
            if (!$fresh && !DB::table('notices')->where('key', $key)->exists()) {
                self::add($key, $meeting->order_id);
            }
        }
    }

    /** Итоговое состояние записи; null — её уже обработали или отложили. */
    private static function process(int $id): ?string
    {
        // Сначала помечаем запись, потом отправляем: если процесс оборвётся, письмо не уйдёт второй раз само.
        $letter = DB::transaction(function () use ($id) {
            $notice = DB::table('notices')->lockForUpdate()->find($id);
            if ($notice->state !== 'pending' || $notice->next_at > now()->toDateTimeString()) {
                return null;
            }
            $letter = self::letter($notice);
            DB::table('notices')->where('id', $id)->update($letter['mail'] ? [
                'state' => 'sending', 'attempts' => $notice->attempts + 1, 'error' => null,
                'value' => $letter['value'], 'text' => $letter['text'], 'recipient' => implode(', ', $letter['to']),
            ] : [
                'state' => 'skipped', 'value' => $letter['value'], 'text' => $letter['text'],
                'error' => $letter['reason'], 'done_at' => now(),
            ]);
            return $letter + ['attempts' => $notice->attempts];
        });
        if (!$letter) {
            return null;
        }
        if (!$letter['mail']) {
            return 'skipped';
        }
        [$subject, $paragraphs] = $letter['mail'];
        try {
            Mail::raw(NoticeTexts::letter($paragraphs, in_array($letter['text'], ['reschedule', 'lead'], true)),
                fn ($m) => $m->to($letter['to'])->subject($subject.' — ателье VOVSUDA'));
            $done = ['state' => 'sent', 'error' => null, 'done_at' => now()];
        } catch (\Throwable $e) {
            $again = !$e instanceof RfcComplianceException && $letter['attempts'] + 1 < self::ATTEMPTS;
            $minutes = self::BACKOFF[min($letter['attempts'], count(self::BACKOFF) - 1)];
            $done = ['state' => $again ? 'pending' : 'failed', 'next_at' => now()->addMinutes($minutes),
                'error' => $e instanceof RfcComplianceException ? 'Неверный адрес почты' : 'Почта хостинга не приняла письмо'];
            Log::warning("Уведомление $id не отправлено: ".mb_substr($e->getMessage(), 0, 300));
        }
        DB::table('notices')->where('id', $id)->update($done);
        return $done['state'];
    }

    /**
     * Письмо по текущему состоянию или причина, по которой его нет.
     *
     * @return array{mail:?array,value:?string,text:?string,to:list<string>,reason:?string}
     */
    private static function letter(object $notice): array
    {
        [$topic, $id] = explode(':', $notice->key);
        $order = $notice->order_id ? DB::table('orders')->find($notice->order_id) : null;
        $past = fn () => DB::table('notices')->where('key', $notice->key)->where('id', '<', $notice->id)
            ->whereIn('state', ['sent', 'skipped'])->whereNotNull('value')->orderByDesc('id');
        $meeting = in_array($topic, ['meeting', 'reminder', 'team'], true) ? DB::table('order_meetings')->find($id) : null;
        $invoice = $topic === 'invoice' ? DB::table('invoices')->find($id) : null;
        $value = $text = $wish = $told = null;
        // Повторяют старое письмо, а о том же уже есть новая запись: напишет она.
        $stale = DB::table('notices')->where('key', $notice->key)->where('id', '>', $notice->id)->exists()
            // Заказ отменён: о примерках больше не пишем.
            || ($meeting && $order?->cancelled_at !== null)
            // Заказ вернули в согласование: пишем только о возврате денег.
            || ($order?->stage === Talk::STAGE && $topic !== 'refund');

        switch ($stale ? null : $topic) {
            case 'request':
            case 'order':
                $text = $topic;
                break;
            case 'lead':
                // Заявку уже взяли в работу или закрыли: писать о ней поздно.
                $text = DB::table('order_requests')->where('id', $id)->value('status') === 'new' ? 'lead' : null;
                break;
            case 'status':
                // Письма различают только «готово» и «ещё в работе». Об оплате и примерках пишут другие поводы.
                $value = match ($now = ClientController::status($order)) {
                    'prepay', 'fitting' => 'work',
                    'payment', 'paid', 'packing' => 'ready',
                    default => $now,
                };
                $last = $past()->first();
                $text = match (true) {
                    $last?->value === $value => null,
                    // Клиент уже смотрит изделие или платит: звать забрать поздно.
                    $value === 'ready' && $now !== 'ready' => null,
                    $value === 'ready' && in_array($last?->value, [null, 'waiting', 'work'], true) => 'ready',
                    $value === 'sent' && $last?->value !== 'delivered' => 'sent',
                    // О доработке пишем, только если последним клиентка получила письмо о готовности.
                    in_array($value, ['waiting', 'work'], true) && $last?->value === 'ready'
                        && $past()->where('state', 'sent')->first()?->text === 'ready' => 'unready',
                    default => null,
                };
                break;
            case 'meeting':
                $value = $meeting->status.' '.substr($meeting->starts_at, 0, 16);
                $text = match (true) {
                    $past()->first()?->value === $value, self::passed($meeting) => null,
                    $meeting->status === 'proposed' => $past()->where('state', 'sent')->exists() ? 'moved' : 'proposed',
                    $meeting->status === 'confirmed' => 'confirmed',
                    default => null,
                };
                break;
            case 'reminder':
                $value = substr($meeting->starts_at, 0, 16);
                $same = $notice->key === 'reminder:'.$meeting->id.':'.$value;
                $text = $same && $meeting->status === 'confirmed' && !self::passed($meeting) ? 'reminder' : null;
                break;
            case 'invoice':
                $text = $invoice->state === 'open' ? 'invoice' : null;
                break;
            case 'refund':
                $value = Refunds::total($order->id);
                // «Ещё» — только относительно суммы, о которой клиентка уже получила письмо.
                $told = (int) $past()->where('state', 'sent')->first()?->value;
                $text = $value === null || $past()->first()?->value === $value ? null : 'refund';
                break;
            case 'team':
                $change = DB::table('order_meeting_changes')->where('meeting_id', $meeting->id)->orderByDesc('id')->first();
                $value = (string) $change->id;
                $wish = $change->note;
                $text = $meeting->status === 'reschedule' ? 'reschedule' : null;
                break;
        }

        $letter = ['mail' => null, 'value' => $value, 'text' => $text, 'to' => [], 'reason' => null];
        if (!$text) {
            return $letter; // Клиентке нечего сообщить: статус прежний или уже не важен.
        }
        $to = match ($topic) {
            'team', 'lead' => Employee::where('role', 'admin')->get()->filter(fn (Employee $e) => $e->canSignIn())->pluck('email')->all(),
            'request' => [DB::table('order_requests')->where('id', $id)->value('email')],
            default => [$order->email],
        };
        $to = array_values(array_filter($to));
        if (!$to) {
            return ['reason' => 'Почта не указана'] + $letter;
        }
        $only = config('atelier.notify_only');
        $allowed = $only === null ? $to : array_values(array_intersect(array_map(ClientCodes::normalize(...), $to), $only));
        if (!$allowed) {
            return ['reason' => 'Стенд пишет только тестовым адресатам'] + $letter;
        }
        if ($topic === 'request' && DB::table('notices')->where('text', 'request')->where('state', 'sent')
            ->where('recipient', $allowed[0])->where('done_at', '>', now()->subDay())->count() >= self::REQUESTS_PER_DAY) {
            return ['reason' => 'На эту почту сегодня уже ушло '.self::REQUESTS_PER_DAY.' письма о заявках'] + $letter;
        }

        if ($topic === 'lead' && DB::table('notices')->where('text', 'lead')->where('state', 'sent')
            ->whereBetween('done_at', [now()->subDay(), now()])->count() >= self::LEADS_PER_DAY) {
            return ['reason' => 'За сутки уже ушло '.self::LEADS_PER_DAY.' писем о новых заявках'] + $letter;
        }

        return ['to' => $allowed, 'mail' => match ($text) {
            'request' => NoticeTexts::request((int) $id),
            'lead' => NoticeTexts::lead((int) $id),
            'order' => NoticeTexts::order($order, Billing::open($order->id)),
            'ready' => NoticeTexts::ready($order, Billing::balance($order, Billing::paid($order->id))),
            'unready', 'sent' => NoticeTexts::{$text}($order),
            'invoice' => NoticeTexts::invoice($order, $invoice),
            'refund' => NoticeTexts::refund($order, (int) $value, $told, Refunds::decision($order->id)),
            'reschedule' => NoticeTexts::reschedule($order, $meeting, $wish),
            default => NoticeTexts::{$text}($order, $meeting),
        }] + $letter;
    }

    private static function passed(object $meeting): bool
    {
        return Carbon::parse($meeting->starts_at, self::TIMEZONE)->isPast();
    }

    /**
     * Письма для карточек администратора: отправленные, неотправленные с причиной и ждущие повтора.
     *
     * @param string $column order_id или request_id
     */
    public static function journal(string $column): \Illuminate\Support\Collection
    {
        return DB::table('notices')->whereNotNull($column)->whereNotNull('text')->orderBy('id')->get()
            ->groupBy($column)->map(fn ($rows) => $rows->map(fn ($row) => [
                'id' => $row->id, 'title' => self::TITLES[$row->text], 'state' => $row->state,
                'to' => $row->recipient, 'error' => $row->error, 'at' => $row->done_at ?? $row->created_at,
            ])->values());
    }
}
