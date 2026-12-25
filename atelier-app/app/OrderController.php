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

    /** Та же доска для страницы, которая обновляет себя сама: resources/fresh.ts. */
    public function fresh(Request $request): Response
    {
        StaffSession::background($request);
        return $this->desk($request);
    }

    public function show(Request $request, int $id): Response
    {
        abort_unless(Orders::for($request->user())->where('id', $id)->exists(), 404);
        return $this->desk($request, ['kind' => 'order', 'id' => $id]);
    }

    /** Новый заказ сразу на согласовании. Пока ничего не введено, его нет: uuid не даст сохранить один заказ дважды. */
    public function create(Request $request): Response
    {
        abort_unless($request->user()->isAdmin(), 403);
        return $this->desk($request, ['kind' => 'new', 'id' => null, 'uuid' => Str::uuid()->toString()]);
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
        $event = Bell::last(); // До чтения заказов: что случится позже, страница догонит сама.

        $query = Orders::for($request->user())
            ->select('id', 'customer', 'phone', 'garment', 'service', 'stage', 'due', 'notes',
                'handover_method', 'handover_state', 'inbound_state', 'cancelled_at', 'price', 'deposit', 'delivery_price')
            ->orderBy('due')->orderByDesc('id');

        if ($admin) {
            // Почта — ключ кабинета клиентки. Её, ник и «Заметки по заказу» мастеру не передаём.
            $query->addSelect('shipment', 'email', 'no_telegram', 'telegram', 'admin_notes', 'uuid', 'draft');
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
            if (!$admin) {
                $order->moves = $frozen ? [] : Workflow::moves($order, $paid, $own);
            }
            // Работа идёт, а первый этап не оплачен. Мастеру — только сам факт.
            $order->unprepaid = !$frozen && !in_array($order->stage, [Talk::STAGE, 'prepay'], true) && Billing::unprepaid($order, $paid);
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
                        ? Fittings::decisions($order->stage, $admin) : [],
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
                $loaded = $calc($order->id);
                $order->billing = Billing::view($order, $payments->get($order->id, collect()), $loaded);
                $order->talk = null;
                // Отменённый заказ, который раньше был в работе, показываем с условиями, на которых его передали.
                if ($order->stage === Talk::STAGE && !($order->cancelled && Talk::agreed($order))) {
                    $fields = Talk::fields($order);
                    $order->talk = ['uuid' => $order->uuid] + self::terms($fields);
                    foreach (self::shown($fields) as $key => $value) {
                        $order->{$key} = $value;
                    }
                }
                foreach (Workflow::targets($order->stage === Talk::STAGE ? Talk::preview($order) : $order, Billing::facts($loaded, $paid)) as $key => $value) {
                    $order->{$key} = $value;
                }
            }
            unset($order->handover_method, $order->handover_state, $order->inbound_state, $order->shipment,
                $order->cancelled_at, $order->price, $order->deposit, $order->delivery_price, $order->uuid, $order->draft);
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
            $prices = DB::table('order_price_changes')
                ->join('employees', 'employees.id', '=', 'order_price_changes.created_by')
                ->select('order_price_changes.*', 'employees.email as author')
                ->orderBy('order_price_changes.id')->get()->groupBy('order_id');
            $notices = Notices::journal('order_id');
            foreach ($orders as $order) {
                $order->price_history = $prices->get($order->id, collect())->map(fn ($change) => [
                    'price' => [$change->from_price, $change->to_price], 'deposit' => [$change->from_deposit, $change->to_deposit],
                    'author' => $change->author, 'created_at' => $change->created_at,
                ])->values();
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
            'event' => $event,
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

    /** Цена и недостающее, пока заказ согласовывают. */
    private static function terms(array $fields): array
    {
        return ['price' => $fields['price'], 'deposit' => $fields['deposit'], 'missing' => Talk::missing($fields)];
    }

    /** Остальные поля согласования: карточка и доска показывают то, о чём договариваются, а не прежние условия. */
    private static function shown(array $fields): array
    {
        $text = ['customer' => 0, 'phone' => 0, 'service' => 0, 'garment' => 0];
        return array_map(strval(...), array_intersect_key($fields, $text))
            + ['email' => $fields['email'], 'telegram' => $fields['telegram'], 'due' => $fields['due'], 'no_telegram' => $fields['no_telegram']];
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
            ...self::shown($fields = Talk::fields($row)), 'talk' => self::terms($fields),
            'closed_at' => $row->status === 'closed' ? $row->handled_at : null,
            'wishes' => $row->wishes, 'reference_url' => $row->reference_url, 'heard_from' => $row->heard_from,
            'utm' => array_filter(['source' => $row->utm_source, 'medium' => $row->utm_medium,
                'campaign' => $row->utm_campaign, 'content' => $row->utm_content, 'term' => $row->utm_term]),
            'consent_pd_at' => $row->consent_pd_at, 'consent_pd_version' => $row->consent_pd_version,
            'consent_marketing_at' => $row->consent_marketing_at,
            'notes' => $row->notes, 'admin_notes' => $row->admin_notes,
            'notices' => $notices->get($row->id, collect()),
            'files' => self::files($files->get($row->id, collect())),
        ])->values()->all();
    }

    /** Заказ, который не нужно согласовывать: все поля известны, он сразу уходит в работу. */
    public function store(Request $request)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $fields = Talk::full($request);
        $notes = array_map(fn ($text) => $text ?: null, self::noteFields($request));
        $id = DB::transaction(function () use ($request, $fields, $notes) {
            $order = Talk::create($fields, $request->user()->id, $notes);
            Talk::agree($order, $request->user()->id);
            return $order->id;
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Сохранить введённое на согласовании. Первое сохранение нового заказа его создаёт. Ответ — для resources/draft.ts. */
    public function talk(Request $request)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $uuid = $request->validate(['uuid' => 'required|uuid'])['uuid'];
        [$fields, $errors] = Talk::sift($request);
        $notes = self::noteFields($request); // Записи нового заказа тоже могут появиться первыми.

        $id = DB::transaction(function () use ($request, $uuid, $fields, $notes) {
            $order = DB::table('orders')->where('uuid', $uuid)->lockForUpdate()->first();
            if (!$order) {
                return array_filter($fields + $notes) ? Talk::create($fields, $request->user()->id, ['uuid' => $uuid] + $notes)->id : null;
            }
            if ($order->stage !== Talk::STAGE || $order->cancelled_at !== null) {
                Orders::reject('stage', 'Заказ уже не на согласовании, обновите страницу');
            }
            Talk::save('orders', $order, $fields);
            if ($notes) {
                DB::table('orders')->where('id', $order->id)->update($notes);
            }
            return $order->id;
        });
        return response()->json(['id' => $id, 'errors' => (object) $errors]);
    }

    /** Почта для кабинета клиента. */
    public function email(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $email = $request->validate(['email' => 'nullable|email|max:255'])['email'] ?? null;

        DB::transaction(function () use ($request, $id, $email) {
            $order = Orders::lock($id);
            $waited = $order->email === null;
            Orders::setEmail($order, $email === null ? null : ClientCodes::normalize($email), $request->user()->id);
            if ($waited) {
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
        if ($notes = self::noteFields($request)) {
            DB::table('orders')->where('id', $id)->update($notes);
        }
        return response()->noContent();
    }

    /** Присланные записи: каждая сохраняется отдельно. */
    public static function noteFields(Request $request): array
    {
        return $request->validate(['notes' => 'sometimes|nullable|string|max:2000', 'admin_notes' => 'sometimes|nullable|string|max:2000']);
    }

    public function stage(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $stages = [Talk::STAGE, ...array_keys(Workflow::STAGES)];
        $data = $request->validate([
            'from' => ['required', 'string', Rule::in([...$stages, Workflow::DONE])],
            'to' => ['required', 'string', Rule::in([...$stages, Talk::AGREED])],
            // Цену доставки вносит администратор, когда выставляет последний счёт.
            'delivery' => ['nullable', ...array_slice(self::MONEY, 1)],
        ]);

        DB::transaction(function () use ($request, $id, $data) {
            ['from' => $from, 'to' => $to] = $data;
            $user = $request->user();
            $order = Orders::lock($id, $user);
            $place = Orders::place($order);
            if ($place === $to) {
                return; // Повтор того же перехода не создаёт новую запись.
            }
            if (!$user->isAdmin() && Orders::closed($order)) {
                Orders::reject('to', 'Заказ закрыт: изделие выдано или заказ отменён');
            }
            if ($place !== $from || ($to === Talk::AGREED && $from !== Talk::STAGE)) {
                Orders::reject('to', 'Стадия уже изменена, обновите страницу');
            }
            if (!$user->isAdmin()) {
                if (!in_array($to, Workflow::moves($order, Billing::paid($id), Orders::meetings($id)), true)) {
                    Orders::reject('to', 'Сейчас в эту стадию перевести нельзя');
                }
                Orders::move($order, $to, $user->id);
                return;
            }
            $shown = $order->stage === Talk::STAGE ? Talk::preview($order) : $order;
            if ($why = Workflow::block($shown, $to, Billing::facts(Billing::load([$order])($id), Billing::paid($id)))) {
                Orders::reject('to', $why);
            }
            Orders::shift($order, $to, $user->id, $data['delivery'] ?? null);
        });
        return self::home($request, $id);
    }

    /** Стадию меняют и с доски: тогда карточка не открывается. */
    public static function home(Request $request, int $id)
    {
        return redirect('/atelier/orders'.($request->boolean('board') ? '' : '/'.$id));
    }
}
