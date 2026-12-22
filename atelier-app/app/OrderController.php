<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

class OrderController
{
    private const MONEY = ['required', 'string', 'regex:/^\d{1,8}([.,]\d{1,2})?$/D'];

    private function kopecks(string $value): int
    {
        [$rubles, $fraction] = array_pad(preg_split('/[.,]/', $value), 2, '');
        return (int) $rubles * 100 + (int) str_pad($fraction, 2, '0');
    }

    public function index(Request $request): Response
    {
        $admin = $request->user()->isAdmin();
        abort_unless($admin || $request->user()->role === 'master', 403);

        $query = DB::table('orders')
            ->select('id', 'customer', 'phone', 'garment', 'service', 'stage', 'due', 'notes')
            ->orderBy('due')->orderByDesc('id');

        if ($admin) {
            $query->addSelect('price', 'deposit');
        }
        $orders = $query->get();
        $history = DB::table('order_stage_changes')
            ->join('employees', 'employees.id', '=', 'order_stage_changes.created_by')
            ->select('order_stage_changes.id', 'order_id', 'from_stage', 'to_stage', 'reverts_id',
                'employees.email as author', 'order_stage_changes.created_at')
            ->orderBy('order_stage_changes.id')->get()->groupBy('order_id');
        foreach ($orders as $order) {
            $changes = $history->get($order->id, collect());
            $undo = Workflow::undoable($changes);
            $order->moves = Workflow::moves($order->service, $order->stage);
            $order->undo = $undo ? ['id' => $undo->id, 'to' => $undo->from_stage] : null;
            $order->history = $changes->map(fn ($change) => [
                'from_stage' => $change->from_stage, 'to_stage' => $change->to_stage,
                'revert' => $change->reverts_id !== null,
                'author' => $change->author, 'created_at' => $change->created_at,
            ])->values();
        }
        if ($admin) {
            $payments = DB::table('payments')->select('order_id', 'uuid', 'amount', 'created_at')
                ->orderBy('created_at')->get()->groupBy('order_id');
            foreach ($orders as $order) {
                $order->payments = $payments->get($order->id, collect());
                $order->balance = $order->price - $order->payments->sum('amount');
            }
        }

        return Inertia::render('Queue', [
            'orders' => $orders,
            'admin' => $admin,
            'services' => Workflow::SERVICES,
            'stages' => Workflow::STAGES,
        ]);
    }

    public function store(Request $request)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'customer' => 'required|string|max:120',
            'phone' => ['required', 'string', 'regex:/^\+?[\d ()-]{7,24}$/D', 'regex:/^(?:\D*\d){7,15}\D*$/D'],
            'garment' => 'required|string|max:150',
            'service' => ['required', 'string', Rule::in(array_keys(Workflow::SERVICES))],
            'notes' => 'nullable|string|max:2000',
            'due' => 'required|date_format:Y-m-d',
            'price' => self::MONEY,
            'deposit' => self::MONEY,
        ]);
        $data['price'] = $this->kopecks($data['price']);
        $data['deposit'] = $this->kopecks($data['deposit']);
        if ($data['deposit'] > $data['price']) {
            throw ValidationException::withMessages(['deposit' => 'Предоплата больше стоимости заказа']);
        }

        DB::transaction(function () use ($request, $data) {
            $id = DB::table('orders')->insertGetId($data + [
                'uuid' => Str::uuid()->toString(),
                'stage' => Workflow::FIRST,
                'created_by' => $request->user()->id,
                'created_at' => now(),
            ]);
            DB::table('order_stage_changes')->insert([
                'order_id' => $id, 'from_stage' => null, 'to_stage' => Workflow::FIRST,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
        });
        return redirect('/atelier');
    }

    public function stage(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $stages = array_keys(Workflow::STAGES);
        $data = $request->validate([
            'from' => ['required', 'string', Rule::in($stages)],
            'to' => ['required', 'string', Rule::in($stages)],
        ]);

        DB::transaction(function () use ($request, $id, $data) {
            $order = DB::table('orders')->lockForUpdate()->find($id);
            abort_unless($order, 404);
            if ($order->stage === $data['to']) {
                return; // Повтор того же перехода не создаёт новую запись.
            }
            if ($order->stage !== $data['from']) {
                throw ValidationException::withMessages(['to' => 'Стадия уже изменена, обновите очередь']);
            }
            if (!Workflow::allows($order->service, $order->stage, $data['to'])) {
                throw ValidationException::withMessages(['to' => 'Такой переход не согласован']);
            }
            DB::table('orders')->where('id', $id)->update(['stage' => $data['to']]);
            DB::table('order_stage_changes')->insert([
                'order_id' => $id, 'from_stage' => $order->stage, 'to_stage' => $data['to'],
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
        });
        return redirect('/atelier');
    }

    /** Возврат последнего действующего перехода. В истории остаются обе записи. */
    public function undo(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $change = (int) $request->validate(['change' => 'required|integer|min:1'])['change'];

        DB::transaction(function () use ($request, $id, $change) {
            $order = DB::table('orders')->lockForUpdate()->find($id);
            abort_unless($order, 404);
            $history = DB::table('order_stage_changes')->where('order_id', $id)->orderBy('id')->get();
            if ($history->contains('reverts_id', $change)) {
                return; // Повтор того же возврата не создаёт новую запись.
            }
            $top = Workflow::undoable($history);
            if (!$top || $top->id !== $change || $top->to_stage !== $order->stage) {
                throw ValidationException::withMessages(['change' => 'Стадия уже изменена, обновите очередь']);
            }
            DB::table('orders')->where('id', $id)->update(['stage' => $top->from_stage]);
            DB::table('order_stage_changes')->insert([
                'order_id' => $id, 'from_stage' => $order->stage, 'to_stage' => $top->from_stage,
                'reverts_id' => $top->id, 'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
        });
        return redirect('/atelier');
    }

    public function payment(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate(['amount' => self::MONEY, 'uuid' => 'required|uuid']);
        $amount = $this->kopecks($data['amount']);

        DB::transaction(function () use ($request, $id, $amount, $data) {
            $order = DB::table('orders')->lockForUpdate()->find($id);
            abort_unless($order, 404);
            $previous = DB::table('payments')->where('uuid', $data['uuid'])->first();
            if ($previous) {
                abort_unless($previous->order_id === $id && $previous->amount === $amount, 409);
                return;
            }

            $paid = DB::table('payments')->where('order_id', $id)->sum('amount');
            if ($amount < 1 || $paid + $amount > $order->price) {
                throw ValidationException::withMessages(['amount' => 'Введите положительную сумму в пределах остатка']);
            }
            DB::table('payments')->insert([
                'order_id' => $id, 'uuid' => $data['uuid'], 'amount' => $amount,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
        });
        return redirect('/atelier');
    }
}
