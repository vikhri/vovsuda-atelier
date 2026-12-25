<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/** Примерки: назначение, перенос, отметки и итог. Правила — в Fittings. */
class MeetingController
{
    /** Время из поля datetime-local, местное время ателье. */
    private const WHEN = ['required', 'date_format:Y-m-d\TH:i'];

    private static function when(string $value): string
    {
        return str_replace('T', ' ', $value);
    }

    /** Запись в историю встречи. Без сотрудника ($by = null) автор — клиентка. */
    private static function record(int $meeting, ?string $from, string $to, string $at, ?string $note, ?int $by): void
    {
        DB::table('order_meeting_changes')->insert([
            'meeting_id' => $meeting, 'from_status' => $from, 'to_status' => $to, 'starts_at' => $at,
            'note' => $note, 'created_by' => $by, 'by_client' => $by === null, 'created_at' => now(),
        ]);
    }

    private static function find(int $order, int $meeting): object
    {
        $row = DB::table('order_meetings')->where('order_id', $order)->find($meeting);
        abort_unless($row, 404);
        return $row;
    }

    /** Предложить время новой примерки. Заказ из «В работе» сам встаёт в «Ожидается примерка». */
    public function store(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $at = self::when($request->validate(['starts_at' => self::WHEN])['starts_at']);

        DB::transaction(function () use ($request, $id, $at) {
            $order = Orders::lock($id, $request->user());
            $pending = Orders::pending(Orders::meetings($id));
            if ($pending && $pending->status === 'proposed' && $pending->starts_at === $at) {
                return; // Повтор того же предложения не создаёт встречу.
            }
            if (Orders::closed($order)) {
                Orders::reject('starts_at', 'Заказ закрыт: изделие выдано или заказ отменён');
            }
            if ($pending) {
                Orders::reject('starts_at', 'Сначала закройте текущую примерку и запишите итог');
            }
            if (!in_array($order->stage, Workflow::FITTING, true)) {
                Orders::reject('starts_at', 'Примерку назначают в стадиях «В работе» и «Ожидается примерка»');
            }
            $meeting = DB::table('order_meetings')->insertGetId([
                'order_id' => $id, 'status' => 'proposed', 'starts_at' => $at,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
            self::record($meeting, null, 'proposed', $at, null, $request->user()->id);
            Notices::meeting($id, $meeting);
            if ($order->stage !== 'fitting') {
                Orders::move($order, 'fitting', $request->user()->id, 'starts_at');
            }
        });
        return redirect('/atelier/orders/'.$id);
    }

    public function status(Request $request, int $id, int $meeting)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $data = $request->validate([
            'action' => ['required', 'string', Rule::in(array_keys(Fittings::ACTIONS))],
            'from' => ['required', 'string', Rule::in(array_keys(Fittings::STATUSES))],
            'starts_at' => ['exclude_unless:action,move', ...self::WHEN],
            'note' => ['exclude_unless:action,request', 'required', 'string', 'max:500'],
        ]);
        $at = isset($data['starts_at']) ? self::when($data['starts_at']) : null;
        Orders::lock($id, $request->user());

        self::change($id, $meeting, $data['action'], $data['from'], $at, $data['note'] ?? null, $request->user()->id);
        return redirect('/atelier/orders/'.$id);
    }

    /**
     * Смена состояния встречи по правилам Fittings::ACTIONS. Права проверяет вызывающая сторона.
     * $by = null — действие клиентки из кабинета.
     */
    public static function change(int $id, int $meeting, string $action, string $from, ?string $at, ?string $note, ?int $by): void
    {
        [$allowed, $to] = Fittings::ACTIONS[$action];
        DB::transaction(function () use ($id, $meeting, $from, $allowed, $to, $at, $note, $by) {
            $order = Orders::lock($id);
            $row = self::find($id, $meeting);
            if ($row->status === $to && ($at === null || $row->starts_at === $at)) {
                return; // Повтор того же действия не создаёт запись.
            }
            if (Orders::closed($order)) {
                Orders::reject('action', 'Заказ закрыт: изделие выдано или заказ отменён');
            }
            if ($order->stage === Talk::STAGE) {
                Orders::reject('action', 'Заказ снова на согласовании, примерки пока не меняются');
            }
            if ($row->status !== $from || !in_array($row->status, $allowed, true)) {
                Orders::reject('action', 'Встреча уже изменена, обновите страницу');
            }
            $starts = $at ?? $row->starts_at;
            DB::table('order_meetings')->where('id', $meeting)->update(['status' => $to, 'starts_at' => $starts]);
            self::record($meeting, $row->status, $to, $starts, $note, $by);
            Notices::meeting($id, $meeting);
            if ($by === null) {
                Bell::add('meeting', $id, $to);
            }
            if ($to === 'reschedule' && $by === null) {
                Notices::reschedule($id, $meeting);
            }
        });
    }

    /** Итог состоявшейся примерки: правки и решение, от него зависит стадия. */
    public function outcome(Request $request, int $id, int $meeting)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $data = $request->validate([
            'decision' => ['required', 'string', Rule::in(array_keys(Fittings::DECISIONS))],
            'outcome' => 'nullable|required_if:decision,rework|string|max:2000',
        ]);
        $data['outcome'] ??= Fittings::NOTHING;

        DB::transaction(function () use ($request, $id, $meeting, $data) {
            $order = Orders::lock($id, $request->user());
            $row = self::find($id, $meeting);
            if ($row->outcome !== null) {
                if ($row->outcome === $data['outcome'] && $row->decision === $data['decision']) {
                    return; // Повтор того же итога.
                }
                Orders::reject('outcome', 'Итог уже записан, обновите страницу');
            }
            if ($row->status !== 'held') {
                Orders::reject('outcome', 'Сначала отметьте, что примерка состоялась');
            }
            if (Orders::closed($order)) {
                Orders::reject('outcome', 'Заказ закрыт: изделие выдано или заказ отменён');
            }
            if (!in_array($data['decision'], Fittings::decisions($order->stage, $request->user()->isAdmin()), true)) {
                Orders::reject('decision', 'Из текущей стадии такой переход не согласован');
            }
            DB::table('order_meetings')->where('id', $meeting)->update([
                'outcome' => $data['outcome'], 'decision' => $data['decision'],
                'outcome_by' => $request->user()->id, 'outcome_at' => now(),
            ]);
            $to = Fittings::DECISIONS[$data['decision']];
            if ($order->stage !== $to) {
                Orders::move($order, $to, $request->user()->id, 'decision');
            }
        });
        return redirect('/atelier/orders/'.$id);
    }
}
