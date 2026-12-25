<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;

class OrderController
{
    public const MONEY = ['required', 'string', 'regex:/^\d{1,8}([.,]\d{1,2})?$/D'];

    public static function kopecks(string $value): int
    {
        [$rubles, $fraction] = array_pad(preg_split('/[.,]/', $value), 2, '');
        return (int) $rubles * 100 + (int) str_pad($fraction, 2, '0');
    }

    public function index(Request $request): Response
    {
        return $this->desk($request);
    }

    public function show(Request $request, int $id): Response
    {
        abort_unless(DB::table('orders')->where('id', $id)->exists(), 404);
        return $this->desk($request, ['kind' => 'order', 'id' => $id]);
    }

    /** Новый заказ: пустой или по заявке. Обработанная заявка открывается сама. */
    public function create(Request $request)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $source = (int) $request->query('request');
        if ($source && !in_array(DB::table('order_requests')->where('id', $source)->value('status'), RequestController::OPEN, true)) {
            return redirect('/atelier/requests/'.$source);
        }
        return $this->desk($request, ['kind' => 'new', 'id' => $source ?: null]);
    }

    /** Заявка. Принятая ведёт в свой заказ. */
    public function request(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $row = DB::table('order_requests')->find($id, ['id', 'order_id']);
        abort_unless($row, 404);
        return $row->order_id ? redirect('/atelier/orders/'.$row->order_id)
            : $this->desk($request, ['kind' => 'request', 'id' => $id]);
    }

    /** Рабочее место: доска заказов и открытая поверх неё карточка. */
    private function desk(Request $request, ?array $card = null): Response
    {
        $admin = $request->user()->isAdmin();
        abort_unless($admin || $request->user()->role === 'master', 403);

        $query = DB::table('orders')
            ->select('id', 'customer', 'phone', 'garment', 'service', 'stage', 'due', 'notes',
                'handover_method', 'handover_state', 'inbound_state', 'cancelled_at', 'price', 'deposit', 'delivery_price')
            ->orderBy('due')->orderByDesc('id');

        if ($admin) {
            // Почта — ключ кабинета клиентки. Её, ник и «Заметки по заказу» мастеру не передаём.
            $query->addSelect('shipment', 'email', 'no_telegram', 'telegram', 'admin_notes');
        }
        $orders = $query->get();
        $payments = DB::table('payments')->orderBy('created_at')
            ->get(['order_id', 'uuid', 'amount', 'created_at', 'yookassa_id'])->groupBy('order_id');
        $history = DB::table('order_stage_changes')
            ->leftJoin('employees', 'employees.id', '=', 'order_stage_changes.created_by')
            ->select('order_stage_changes.id', 'order_id', 'from_stage', 'to_stage', 'reverts_id',
                'employees.email as author', 'order_stage_changes.created_at')
            ->orderBy('order_stage_changes.id')->get()->groupBy('order_id');
        $meetings = DB::table('order_meetings')
            ->leftJoin('employees', 'employees.id', '=', 'order_meetings.outcome_by')
            ->select('order_meetings.*', 'employees.email as outcome_author')
            ->orderBy('order_meetings.id')->get()->groupBy('order_id');
        // Действия клиентки из кабинета записаны без сотрудника.
        $meetingChanges = DB::table('order_meeting_changes')
            ->leftJoin('employees', 'employees.id', '=', 'order_meeting_changes.created_by')
            ->select('order_meeting_changes.*', 'employees.email as author')
            ->orderBy('order_meeting_changes.id')->get()->groupBy('meeting_id');
        $receipt = DB::table('order_handover_changes')
            ->join('employees', 'employees.id', '=', 'order_handover_changes.created_by')
            ->select('order_handover_changes.*', 'employees.email as author')
            // Номер отправления мастеру не передаётся.
            ->when(!$admin, fn ($q) => $q->where('field', '!=', 'shipment'))
            ->orderBy('order_handover_changes.id')->get()->groupBy('order_id');

        $calc = $admin ? Billing::load($orders) : null;
        foreach ($orders as $order) {
            $frozen = Orders::closed($order);
            $paid = (int) $payments->get($order->id, collect())->sum('amount');
            $settled = Billing::settled($order, $paid);
            $changes = $history->get($order->id, collect());
            $own = $meetings->get($order->id, collect());
            $order->moves = $frozen ? [] : Workflow::moves($order, $paid, $own, $admin);
            // Работа идёт, а первый этап не оплачен. Мастеру — только сам факт.
            $order->unprepaid = !$frozen && $order->stage !== 'prepay' && Billing::unprepaid($order, $paid);
            $order->frozen = $frozen;
            $order->history = $changes->map(fn ($change) => [
                'from_stage' => $change->from_stage, 'to_stage' => $change->to_stage,
                'revert' => $change->reverts_id !== null,
                'author' => $change->author ?? 'программа', 'created_at' => $change->created_at,
            ])->values();
            $pending = Orders::pending($own);
            $number = 0;
            $order->meetings = $own->map(function ($meeting) use (&$number, $order, $frozen, $admin, $meetingChanges) {
                return [
                    'id' => $meeting->id, 'status' => $meeting->status, 'starts_at' => $meeting->starts_at,
                    'n' => $meeting->status === 'noshow' ? null : ++$number,
                    'outcome' => $meeting->outcome, 'decision' => $meeting->decision,
                    'outcome_author' => $meeting->outcome_author, 'outcome_at' => $meeting->outcome_at,
                    'actions' => $frozen ? [] : Fittings::actions($meeting->status),
                    'decisions' => !$frozen && $meeting->status === 'held' && $meeting->outcome === null
                        ? Fittings::decisions($order->stage) : [],
                    'history' => $meetingChanges->get($meeting->id, collect())->map(fn ($change) => [
                        'from' => $change->from_status, 'to' => $change->to_status, 'starts_at' => $change->starts_at,
                        'note' => $change->note, 'author' => $change->by_client ? 'клиент' : $change->author,
                        'created_at' => $change->created_at,
                    ])->values(),
                ];
            })->values();
            $order->can_meet = !$frozen && !$pending && in_array($order->stage, Workflow::FITTING, true);
            $order->attention = match (true) {
                $order->cancelled_at !== null => null,
                $own->contains('status', 'reschedule') => 'reschedule',
                $own->contains(fn ($m) => $m->status === 'held' && $m->outcome === null) => 'outcome',
                default => null,
            };

            $log = $receipt->get($order->id, collect());
            $undoReceipt = fn (string $field) => $admin && ($top = Handover::undoable($log, $field))
                ? ['id' => $top->id, 'to' => $top->from_value] : null;
            $ready = Orders::ready($order, $own);
            $order->handover = [
                // Мастеру — только сам факт, без сумм.
                'awaiting_payment' => $order->stage === 'payment' && $ready && !$settled && $order->handover_state === null,
                'method' => $order->handover_method, 'state' => $order->handover_state,
                'inbound' => $order->inbound_state,
                'marks' => Handover::marks($order, $ready && $settled),
                'undo' => ['handover_state' => $undoReceipt('handover_state'), 'inbound_state' => $undoReceipt('inbound_state')],
                'history' => $log->map(fn ($change) => [
                    'field' => $change->field, 'from' => $change->from_value, 'to' => $change->to_value,
                    'revert' => $change->reverts_id !== null,
                    'author' => $change->author, 'created_at' => $change->created_at,
                ])->values(),
            ] + ($admin ? ['shipment' => $order->shipment] : []);
            $order->cancelled = $order->cancelled_at !== null;
            if ($admin) {
                $order->billing = Billing::view($order, $payments->get($order->id, collect()), $calc($order->id));
            }
            unset($order->handover_method, $order->handover_state, $order->inbound_state, $order->shipment,
                $order->cancelled_at, $order->price, $order->deposit, $order->delivery_price);
        }
        // Вложения и референс из заявки видны в карточке заказа обеим ролям.
        $sources = DB::table('order_requests')->whereNotNull('order_id')->get(['id', 'order_id', 'reference_url'])->keyBy('order_id');
        $files = DB::table('order_request_files')->whereIn('request_id', $sources->pluck('id'))
            ->orderBy('id')->get(['id', 'request_id', 'name', 'mime'])->groupBy('request_id');
        foreach ($orders as $order) {
            $source = $sources->get($order->id);
            $order->reference = $source?->reference_url;
            $order->attachments = $source ? self::files($files->get($source->id, collect())) : [];
        }
        if ($admin) {
            $emails = DB::table('order_email_changes')
                ->join('employees', 'employees.id', '=', 'order_email_changes.created_by')
                ->select('order_id', 'from_value', 'to_value', 'employees.email as author', 'order_email_changes.created_at')
                ->orderBy('order_email_changes.id')->get()->groupBy('order_id');
            $notices = Notices::journal('order_id');
            foreach ($orders as $order) {
                $order->no_telegram = (bool) $order->no_telegram;
                $order->notices = $notices->get($order->id, collect());
                $order->email_history = $emails->get($order->id, collect())->map(fn ($change) => [
                    'from' => $change->from_value, 'to' => $change->to_value,
                    'author' => $change->author, 'created_at' => $change->created_at,
                ])->values();
            }
            if (Crm::enabled()) {
                $crm = CrmSync::states();
                foreach ($orders as $order) {
                    $order->crm = $crm[$order->id];
                }
            }
        }
        // Запрос переноса и незаписанный итог — первыми, выданные — в конце, остальные по дате выдачи.
        $orders = $orders->sortBy(fn ($order) => [
            $order->attention === null, $order->frozen, $order->due, -$order->id,
        ])->values();

        return Inertia::render('Queue', [
            'orders' => $orders,
            'card' => $card,
            'admin' => $admin,
            // Заявки видит только администратор: мастеру этот ключ не передаётся.
            ...($admin ? ['requests' => self::requests(($card['kind'] ?? '') === 'request' ? $card['id'] : null), 'heard' => RequestController::HEARD] : []),
            'services' => Workflow::SERVICES,
            'stages' => Workflow::STAGES,
            'pastStages' => Workflow::PAST,
            'meetingStatuses' => Fittings::STATUSES,
            'decisions' => Fittings::DECISIONS,
            'methods' => Handover::METHODS,
            'handoverStates' => Handover::STATES,
            'inboundStates' => Handover::INBOUND,
        ]);
    }

    /** Вложения для карточки: ссылка на просмотр по правам, без пути на диске. */
    private static function files(iterable $files): array
    {
        return collect($files)->map(fn ($file) => [
            'name' => $file->name, 'image' => str_starts_with($file->mime, 'image/'),
            'url' => '/atelier/requests/'.$file->request_id.'/files/'.$file->id,
        ])->values()->all();
    }

    /** Новые заявки и согласование, последние сверху, затем 20 последних закрытых и открытая сейчас. */
    private static function requests(?int $opened): array
    {
        $rows = DB::table('order_requests')->whereIn('status', RequestController::OPEN)->orderByDesc('id')->get()
            ->concat(DB::table('order_requests')->where('status', 'closed')->orderByDesc('handled_at')->limit(20)->get());
        if ($opened && !$rows->contains('id', $opened)) {
            $rows->push(DB::table('order_requests')->find($opened));
        }
        $files = DB::table('order_request_files')->whereIn('request_id', $rows->pluck('id'))
            ->orderBy('id')->get(['id', 'request_id', 'name', 'mime'])->groupBy('request_id');
        $notices = Notices::journal('request_id');

        return $rows->map(fn ($row) => [
            'id' => $row->id, 'status' => $row->status, 'created_at' => $row->created_at,
            'customer' => $row->customer, 'phone' => $row->phone, 'email' => $row->email,
            'service' => $row->service, 'garment' => $row->garment, 'desired_date' => $row->desired_date,
            'wishes' => $row->wishes, 'reference_url' => $row->reference_url, 'heard_from' => $row->heard_from,
            'utm' => array_filter(['source' => $row->utm_source, 'medium' => $row->utm_medium,
                'campaign' => $row->utm_campaign, 'content' => $row->utm_content, 'term' => $row->utm_term]),
            'consent_pd_at' => $row->consent_pd_at, 'consent_pd_version' => $row->consent_pd_version,
            'consent_marketing_at' => $row->consent_marketing_at,
            'no_telegram' => (bool) $row->no_telegram, 'telegram' => $row->telegram,
            'notes' => $row->notes, 'admin_notes' => $row->admin_notes,
            'notices' => $notices->get($row->id, collect()),
            'files' => self::files($files->get($row->id, collect())),
        ])->values()->all();
    }

    public function store(Request $request)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'customer' => 'required|string|max:120',
            'phone' => ['required', 'string', 'regex:/^\+?[\d ()-]{7,24}$/D', 'regex:/^(?:\D*\d){7,15}\D*$/D'],
            'email' => 'nullable|email|max:255',
            'garment' => 'required|string|max:150',
            'service' => ['required', 'string', Rule::in(array_keys(Workflow::SERVICES))],
            'notes' => 'nullable|string|max:2000',
            'admin_notes' => 'nullable|string|max:2000',
            'due' => 'required|date_format:Y-m-d',
            'price' => self::MONEY,
            'deposit' => self::MONEY,
            'no_telegram' => 'boolean',
            'telegram' => Telegram::RULES,
            'request_id' => 'nullable|integer|min:1',
        ]);
        $requestId = $data['request_id'] ?? null;
        unset($data['request_id']);
        $data['email'] = isset($data['email']) ? ClientCodes::normalize($data['email']) : null;
        $data['telegram'] = Telegram::nick($data['telegram'] ?? null);
        $data['price'] = self::kopecks($data['price']);
        $data['deposit'] = self::kopecks($data['deposit']);
        if ($data['service'] === 'repair') {
            $data['deposit'] = 0; // Ремонт оплачивается целиком, когда вещь готова.
        }
        Billing::checkStages($data['service'], $data['price'], $data['deposit']);

        $orderId = DB::transaction(function () use ($request, $data, $requestId) {
            // Заказ из заявки: она новая или на согласовании, иначе её уже приняли или закрыли.
            if ($requestId) {
                $source = DB::table('order_requests')->lockForUpdate()->find($requestId);
                abort_unless($source, 404);
                if (!in_array($source->status, RequestController::OPEN, true)) {
                    Orders::reject('request_id', 'Заявка уже обработана, обновите страницу');
                }
            }
            $uuid = Str::uuid()->toString();
            $stage = Workflow::first($data['service']);
            $id = DB::table('orders')->insertGetId($data + [
                'uuid' => $uuid,
                'stage' => $stage,
                // Вещь в ремонт ещё нужно получить от клиентки.
                'inbound_state' => $data['service'] === 'repair' ? 'waiting' : null,
                'created_by' => $request->user()->id,
                'created_at' => now(),
            ]);
            DB::table('order_stage_changes')->insert([
                'order_id' => $id, 'from_stage' => null, 'to_stage' => $stage,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
            CrmSync::order($id, $uuid, $stage);
            // Письмо о заказе раньше счёта: у пошива первый счёт входит в него, см. Notices::invoice.
            Notices::order($id, $stage === 'prepay');
            Billing::auto(Orders::lock($id), $request->user()->id);
            if ($requestId) {
                DB::table('order_requests')->where('id', $requestId)->update([
                    'status' => 'accepted', 'order_id' => $id,
                    'handled_by' => $request->user()->id, 'handled_at' => now(),
                ]);
            }
            return $id;
        });
        return redirect('/atelier/orders/'.$orderId);
    }

    /** Почта для кабинета клиентки. Смена сразу меняет, кто видит заказ, и пишется в историю. */
    public function email(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $email = $request->validate(['email' => 'nullable|email|max:255'])['email'] ?? null;
        $email = $email === null ? null : ClientCodes::normalize($email);

        DB::transaction(function () use ($request, $id, $email) {
            $order = Orders::lock($id);
            if ($order->email === $email) {
                return; // Повтор не создаёт запись.
            }
            DB::table('orders')->where('id', $id)->update(['email' => $email]);
            DB::table('order_email_changes')->insert([
                'order_id' => $id, 'from_value' => $order->email, 'to_value' => $email,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
            if ($order->email === null) {
                $order->email = $email;
                Billing::auto($order, $request->user()->id); // Счёт ждал почту.
            }
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Ник клиента в Telegram. Указали ник — отметка «нет Telegram» снимается. */
    public function telegram(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        abort_unless(DB::table('orders')->where('id', $id)->exists(), 404);
        $nick = Telegram::nick($request->validate(['telegram' => Telegram::RULES])['telegram'] ?? null);
        DB::table('orders')->where('id', $id)->update(['telegram' => $nick] + ($nick === null ? [] : ['no_telegram' => false]));
        return redirect('/atelier/orders/'.$id);
    }

    /** «Комментарий мастеру» и «Заметки по заказу»: пишет администратор, заметки мастеру не передаются. */
    public function notes(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        abort_unless(DB::table('orders')->where('id', $id)->exists(), 404);
        DB::table('orders')->where('id', $id)->update(self::noteFields($request));
        return redirect('/atelier/orders/'.$id);
    }

    /** @return array{notes:?string,admin_notes:?string} */
    public static function noteFields(Request $request): array
    {
        $data = $request->validate(['notes' => 'nullable|string|max:2000', 'admin_notes' => 'nullable|string|max:2000']);
        return ['notes' => $data['notes'] ?? null, 'admin_notes' => $data['admin_notes'] ?? null];
    }

    public function stage(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $stages = array_keys(Workflow::STAGES);
        $data = $request->validate([
            'from' => ['required', 'string', Rule::in($stages)],
            'to' => ['required', 'string', Rule::in($stages)],
            // Цену доставки вносит администратор, когда выставляет последний счёт.
            'delivery' => ['nullable', ...array_slice(self::MONEY, 1)],
        ]);

        DB::transaction(function () use ($request, $id, $data) {
            $order = Orders::lock($id);
            if ($order->stage === $data['to']) {
                return; // Повтор того же перехода не создаёт новую запись.
            }
            if (Orders::closed($order)) {
                Orders::reject('to', 'Заказ закрыт: изделие выдано или заказ отменён');
            }
            if ($order->stage !== $data['from']) {
                Orders::reject('to', 'Стадия уже изменена, обновите страницу');
            }
            $paid = Billing::paid($id);
            if (!in_array($data['to'], Workflow::moves($order, $paid, Orders::meetings($id), $request->user()->isAdmin()), true)) {
                Orders::reject('to', 'Сейчас в эту стадию перевести нельзя');
            }
            if ($data['to'] === 'payment' && $order->handover_method === 'delivery') {
                if (!isset($data['delivery'])) {
                    Orders::reject('delivery', 'Укажите стоимость доставки');
                }
                Billing::ensureIdle($id, 'to');
                Billing::setDelivery($order, max(self::kopecks($data['delivery']), $paid - $order->price, 0));
                if (Billing::balance($order, $paid) <= 0) {
                    Orders::reject('delivery', 'Доплачивать нечего, вещь можно отправлять');
                }
            }
            Orders::move($order, $data['to'], $request->user()->id);
        });
        return self::home($request, $id);
    }

    /** Стадию меняют и с доски: тогда карточка не открывается. */
    private static function home(Request $request, int $id)
    {
        return redirect('/atelier/orders'.($request->boolean('board') ? '' : '/'.$id));
    }
}
