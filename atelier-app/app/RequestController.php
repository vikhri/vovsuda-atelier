<?php

namespace App;

use Illuminate\Database\Query\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Заявка с публичной формы: сохранение, подтверждение клиентке, вложения по правам,
 * согласование, заметки и перевод заявки администратором. Заказ из согласованной заявки создаёт Talk.
 */
class RequestController
{
    /** Заявка без заказа: новая или на согласовании. Ещё бывает closed и accepted — заказ создан. */
    public const OPEN = ['new', 'talk'];
    /** Колонка доски => состояние заявки. */
    private const PLACES = ['requests' => 'new', Talk::STAGE => 'talk', Workflow::DONE => 'closed'];
    /** Версия текста согласия на обработку ПДн, сохраняется в заявке. Текст — в Apply.vue. */
    public const PD_VERSION = 'atelier-pd-2026-12-22';
    public const POLICY_URL = 'https://vovsuda.com/include/licenses_detail.php';
    /** Только российский номер, в том виде, в каком его оформляет форма: resources/phone.ts. */
    private const PHONE = '/^\+7 \d{3} \d{3}-\d{2}-\d{2}$/D';
    public const HEARD = [
        'instagram' => 'Instagram', 'telegram' => 'Telegram', 'site' => 'Сайт vovsuda.com',
        'store' => 'Шоурум VOVSUDA', 'friends' => 'Рекомендация', 'other' => 'Другое',
    ];
    /** Форму быстрее этого не заполнить, отправку раньше считаем ботом. */
    private const MIN_SECONDS = 3;
    /** Сколько дней клиентка видит в кабинете заявку, закрытую без заказа. */
    private const CLOSED_DAYS = 30;
    private const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];

    public function form(Request $request): Response
    {
        return Inertia::render('Apply', [
            'services' => Workflow::SERVICES,
            'heard' => self::HEARD,
            'policy' => self::POLICY_URL,
            'started' => Crypt::encryptString((string) time()),
            'uuid' => Str::uuid()->toString(),
            'account' => $request->session()->get(ClientController::SESSION),
            'today' => self::today(),
            'stand' => app()->environment('staging'),
            'limits' => ['files' => Files::MAX, 'mb' => Files::MAX_KB / 1024],
        ]);
    }

    public function store(Request $request)
    {
        $data = $request->validate([
            'uuid' => 'required|uuid',
            'service' => ['required', 'string', Rule::in(array_keys(Workflow::SERVICES))],
            'customer' => 'required|string|max:120',
            'phone' => ['required', 'string', 'regex:'.self::PHONE],
            // Почта обязательна: по ней клиентка входит в кабинет заказа. Вошедшему форма показывает почту кабинета (account),
            // и заявка идёт на неё: почту и отметку про Telegram из формы тогда не берём, а новый ник берём.
            'account' => 'nullable|string|max:255',
            'email' => 'exclude_with:account|required|email|max:255',
            'garment' => 'required|string|max:150',
            'desired_date' => 'nullable|date_format:Y-m-d|after_or_equal:'.self::today(),
            'wishes' => 'nullable|string|max:2000',
            'reference_url' => 'nullable|url:http,https|max:500',
            'heard_from' => ['nullable', 'string', Rule::in(array_keys(self::HEARD))],
            'consent_pd' => 'accepted',
            'consent_marketing' => 'boolean',
            'no_telegram' => 'exclude_with:account|boolean',
            'telegram' => Telegram::RULES,
            'started' => 'required|string',
            'website' => 'nullable|string',
        ] + Files::rules(Files::IMAGES + Files::PDF) + array_fill_keys(self::UTM, 'nullable|string|max:150'));

        $started = rescue(fn () => (int) Crypt::decryptString($data['started']), 0, false);
        if ($started < time() - 86400) {
            Orders::reject('started', 'Страница была открыта больше суток. Нажмите «Отправить заявку» ещё раз');
        }
        // Ловушка для ботов: ответ как при успехе, заявка не сохраняется.
        if (($data['website'] ?? '') !== '' || time() - $started < self::MIN_SECONDS) {
            return redirect('/atelier/zayavka/prinyata');
        }
        if ($id = DB::table('order_requests')->where('uuid', $data['uuid'])->value('id')) {
            return $this->accepted($id); // Повтор той же отправки.
        }
        $account = $data['account'] ?? null;
        // Вышли из кабинета или вошли с другой почтой, пока форма была открыта: без ведома клиента почту не меняем.
        if ($account !== null && $account !== $request->session()->get(ClientController::SESSION)) {
            Orders::reject('account', 'Вход в кабинет изменился, проверьте почту и отправьте заявку ещё раз');
        }
        $email = $account ?? ClientCodes::normalize($data['email']);
        $nick = Telegram::nick($data['telegram'] ?? null);
        // Вошедший указал ник — значит, писать можно, что бы ни было отмечено раньше.
        $noTelegram = $account !== null ? $nick === null && self::noTelegram($account) : $data['no_telegram'] ?? false;

        $stored = [];
        try {
            $id = DB::transaction(function () use ($request, $data, $email, $noTelegram, $nick, &$stored) {
                $id = DB::table('order_requests')->insertGetId([
                    'uuid' => $data['uuid'], 'customer' => $data['customer'], 'phone' => $data['phone'],
                    'email' => $email, 'service' => $data['service'], 'garment' => $data['garment'],
                    'desired_date' => $data['desired_date'] ?? null, 'wishes' => $data['wishes'] ?? null,
                    'reference_url' => $data['reference_url'] ?? null, 'heard_from' => $data['heard_from'] ?? null,
                    'consent_pd_at' => now(), 'consent_pd_version' => self::PD_VERSION,
                    'consent_marketing_at' => ($data['consent_marketing'] ?? false) ? now() : null,
                    'no_telegram' => $noTelegram, 'telegram' => $nick,
                    'status' => 'new', 'created_at' => now(),
                ] + array_map(fn ($key) => $data[$key] ?? null, array_combine(self::UTM, self::UTM)));
                foreach ($request->file('files', []) as $file) {
                    $saved = Files::save($file, 'requests/'.$data['uuid']);
                    $stored[] = $saved['path'];
                    DB::table('order_request_files')->insert($saved + ['request_id' => $id, 'created_at' => now()]);
                }
                Notices::request($id);
                Bell::add('request', null, request: $id);
                return $id;
            });
        } catch (\Throwable $e) {
            Files::delete($stored);
            // Параллельный повтор с тем же ключом уже сохранил заявку.
            if ($e instanceof UniqueConstraintViolationException
                && ($id = DB::table('order_requests')->where('uuid', $data['uuid'])->value('id'))) {
                return $this->accepted($id);
            }
            throw $e;
        }
        return $this->accepted($id);
    }

    /** День в ателье: в полночь по Москве на сервере ещё вчера. */
    private static function today(): string
    {
        return now('Europe/Moscow')->toDateString();
    }

    /** Последний ответ про Telegram с этой почтой, из заказа или заявки. Ответа нет — писать можно, как без отметки в форме. */
    private static function noTelegram(string $email): bool
    {
        $last = fn (string $table) => DB::table($table)->where('email', $email)->orderByDesc('created_at')->orderByDesc('id')
            ->first(['no_telegram', 'created_at']);
        return (bool) collect([$last('orders'), $last('order_requests')])->filter()->sortByDesc('created_at')->first()?->no_telegram;
    }

    private function accepted(int $id)
    {
        return redirect('/atelier/zayavka/prinyata')->with('request_number', $id);
    }

    public function thanks(Request $request)
    {
        $id = $request->session()->get('request_number');
        $row = $id ? DB::table('order_requests')->find($id) : null;
        return Inertia::render('Applied', [
            'number' => $id,
            // Ярлык заявки: только то, что человек сейчас отправил сам.
            'request' => $row ? [
                'service' => Workflow::SERVICES[$row->service], 'repair' => $row->service === 'repair',
                'garment' => $row->garment, 'customer' => $row->customer,
                'date' => $row->desired_date ? substr($row->desired_date, 0, 10) : null, 'link' => (bool) $row->reference_url,
                'files' => DB::table('order_request_files')->where('request_id', $id)->count(),
            ] : null,
            'email' => $row?->email,
            'account' => $request->session()->get(ClientController::SESSION),
            'stand' => app()->environment('staging'),
        ]);
    }

    /**
     * Заявки, которые видит в кабинете владелица почты: новые, на согласовании и недавно закрытые без заказа.
     * Вместо принятой заявки показывается её заказ. По тем же заявкам пускает вход, см. ClientCodes::known.
     */
    public static function forClient(string $email): Builder
    {
        return DB::table('order_requests')->where('email', $email)->where(fn ($q) => $q->whereIn('status', self::OPEN)
            ->orWhere(fn ($q) => $q->where('status', 'closed')->where('handled_at', '>', now()->subDays(self::CLOSED_DAYS))));
    }

    /** Вложение: администратору всегда, мастеру — вместе с заказом, созданным по заявке. */
    public function file(Request $request, int $id, int $file): StreamedResponse
    {
        $row = DB::table('order_request_files')
            ->join('order_requests', 'order_requests.id', '=', 'order_request_files.request_id')
            ->where('order_request_files.id', $file)->where('order_requests.id', $id)
            ->select('order_request_files.*', 'order_requests.order_id')->first();
        abort_unless($row, 404);
        abort_unless($request->user()->isAdmin()
            || ($row->order_id && Orders::for($request->user())->where('id', $row->order_id)->exists()), 403);

        return Files::send($row);
    }

    /**
     * Куда администратор может перевести заявку, колонками доски, как у заказа. Новую — только в согласование.
     *
     * @return array{moves:list<string>,blocks:array<string,string>}
     */
    public static function targets(object $row): array
    {
        $place = array_flip(self::PLACES)[$row->status] ?? null;
        if ($place === 'requests') {
            return ['moves' => [Talk::STAGE], 'blocks' => []];
        }
        $fields = Talk::fields($row);
        $result = ['moves' => [], 'blocks' => []];
        foreach (['requests', Talk::STAGE, ...array_keys(Workflow::STAGES), Workflow::DONE] as $to) {
            $why = match (true) {
                !isset(Workflow::STAGES[$to]) => null,
                $place === Workflow::DONE && ($lacks = Talk::lacks($fields)) => $lacks.': сначала верните заявку в «Согласование»',
                $to === 'prepay' => Workflow::prepaid((object) ['price' => 0, 'service' => $fields['service']], 0),
                default => null,
            };
            if ($why) {
                $result['blocks'][$to] = $why;
            } elseif ($to !== $place) {
                $result['moves'][] = $to;
            }
        }
        return $result;
    }

    /** Перевести заявку: между «Заявками», «Согласованием» и «Завершёнными» или в работу — тогда из неё получается заказ. */
    public function status(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'from' => ['required', Rule::in(self::PLACES)],
            'to' => ['required', Rule::in([...self::PLACES, ...array_keys(Workflow::STAGES), Talk::AGREED])],
        ]);
        $order = DB::transaction(function () use ($request, $id, $data) {
            ['from' => $from, 'to' => $to] = $data;
            $by = $request->user()->id;
            $row = DB::table('order_requests')->lockForUpdate()->find($id);
            abort_unless($row, 404);
            if ($row->status === $to) {
                return null; // Повтор.
            }
            if ($row->status !== $from) {
                Orders::reject('status', 'Заявка уже изменена, обновите страницу');
            }
            $targets = self::targets($row);
            $place = array_flip(self::PLACES)[$to] ?? $to;
            if ($to === Talk::AGREED ? $from !== 'talk' : !in_array($place, $targets['moves'], true)) {
                Orders::reject('status', $targets['blocks'][$place] ?? 'Сначала переведите заявку в «Согласование»');
            }
            $handled = ['handled_by' => $by, 'handled_at' => now()];
            if (in_array($to, self::PLACES, true)) {
                DB::table('order_requests')->where('id', $id)->update(['status' => $to] + $handled);
                return null;
            }
            $order = Talk::create(Talk::fields($row), $by, [
                'notes' => ($row->notes ?? $row->wishes) ?: null, 'admin_notes' => $row->admin_notes ?: null,
            ]);
            DB::table('order_requests')->where('id', $id)->update(['status' => 'accepted', 'order_id' => $order->id] + $handled);
            Orders::shift($order, $to, $by);
            return $order->id;
        });
        // С доски заявку переводят, не открывая карточку.
        return $order ? OrderController::home($request, $order)
            : redirect($request->boolean('board') ? '/atelier/orders' : '/atelier/requests/'.$id);
    }

    /** Сохранить введённое на согласовании. Сама заявка остаётся такой, какой её отправил клиент. */
    public function talk(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        [$fields, $errors] = Talk::sift($request);
        DB::transaction(function () use ($id, $fields) {
            $row = DB::table('order_requests')->lockForUpdate()->find($id);
            abort_unless($row, 404);
            if ($row->status !== 'talk') {
                Orders::reject('stage', 'Заявка уже не на согласовании, обновите страницу');
            }
            Talk::save('order_requests', $row, $fields);
        });
        return response()->json(['errors' => (object) $errors]);
    }

    /** Заметки о разговоре и комментарий мастеру: при создании заказа переходят в него. */
    public function notes(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        abort_unless(DB::table('order_requests')->where('id', $id)->exists(), 404);
        if ($notes = OrderController::noteFields($request)) {
            // Пустая строка — комментарий стёрли: пожелания клиента в него больше не подставляем.
            DB::table('order_requests')->where('id', $id)->update(array_map(strval(...), $notes));
        }
        return response()->noContent();
    }
}
