<?php

namespace App;

use Illuminate\Database\Query\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Заявка с публичной формы: сохранение, подтверждение клиентке, вложения по правам,
 * согласование, заметки, закрытие и возврат заявки администратором. Заказ из заявки создаёт OrderController::store.
 */
class RequestController
{
    /** Заявка без заказа: новая или на согласовании. Ещё бывает closed и accepted — заказ создан. */
    public const OPEN = ['new', 'talk'];
    /** Версия текста согласия на обработку ПДн, сохраняется в заявке. Текст — в Apply.vue. */
    public const PD_VERSION = 'atelier-pd-2026-12-22';
    public const POLICY_URL = 'https://vovsuda.com/include/licenses_detail.php';
    /** Только российский номер, в том виде, в каком его оформляет форма: resources/phone.ts. */
    private const PHONE = '/^\+7 \d{3} \d{3}-\d{2}-\d{2}$/D';
    public const HEARD = [
        'instagram' => 'Instagram', 'telegram' => 'Telegram', 'site' => 'Сайт vovsuda.com',
        'store' => 'Шоурум VOVSUDA', 'friends' => 'Рекомендация', 'other' => 'Другое',
    ];
    public const FILE_TYPES = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'application/pdf' => 'pdf'];
    public const MAX_FILES = 5;
    public const MAX_KB = 10240;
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
            'limits' => ['files' => self::MAX_FILES, 'mb' => self::MAX_KB / 1024],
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
            'files' => 'nullable|array|max:'.self::MAX_FILES,
            // Тип проверяется и по расширению, и по содержимому файла.
            'files.*' => ['file', 'max:'.self::MAX_KB, 'mimes:jpg,jpeg,png,webp,pdf',
                'mimetypes:'.implode(',', array_keys(self::FILE_TYPES))],
            'started' => 'required|string',
            'website' => 'nullable|string',
        ] + array_fill_keys(self::UTM, 'nullable|string|max:150'));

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
                    $mime = $file->getMimeType();
                    $path = $file->storeAs('requests/'.$data['uuid'], Str::random(32).'.'.self::FILE_TYPES[$mime], 'local');
                    $stored[] = $path;
                    DB::table('order_request_files')->insert([
                        'request_id' => $id, 'path' => $path, 'mime' => $mime, 'size' => $file->getSize(),
                        'name' => self::safeName($file->getClientOriginalName(), self::FILE_TYPES[$mime]),
                        'created_at' => now(),
                    ]);
                }
                Notices::request($id);
                return $id;
            });
        } catch (\Throwable $e) {
            Storage::disk('local')->delete($stored);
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

    /** Имя файла для показа: без пути и управляющих символов, с расширением по типу. */
    private static function safeName(string $name, string $ext): string
    {
        $base = trim(preg_replace('/[^\pL\pN ._()-]+/u', '_', pathinfo($name, PATHINFO_FILENAME)), ' ._');
        return mb_substr($base !== '' ? $base : 'file', 0, 100).'.'.$ext;
    }

    /** Вложение: администратору всегда, мастеру — когда по заявке создан заказ. */
    public function file(Request $request, int $id, int $file): StreamedResponse
    {
        $row = DB::table('order_request_files')
            ->join('order_requests', 'order_requests.id', '=', 'order_request_files.request_id')
            ->where('order_request_files.id', $file)->where('order_requests.id', $id)
            ->select('order_request_files.*', 'order_requests.order_id')->first();
        abort_unless($row, 404);
        abort_unless($request->user()->isAdmin() || ($row->order_id && $request->user()->role === 'master'), 403);

        return self::send($row);
    }

    /** Файл заявки в ответе: тип известен заранее, страница из него не исполняется и не кешируется. */
    public static function send(object $row): StreamedResponse
    {
        return Storage::disk('local')->response($row->path, $row->name, [
            'Content-Type' => $row->mime,
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => 'sandbox; default-src \'none\'; img-src \'self\'; style-src \'unsafe-inline\'',
            'Cache-Control' => 'private, no-store',
        ], $row->mime === 'application/pdf' ? 'attachment' : 'inline');
    }

    /** Взять заявку в согласование, закрыть без заказа (спам, отказ) или вернуть в новые. */
    public function status(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate(['from' => 'required|in:new,talk,closed', 'to' => 'required|in:new,talk,closed']);
        DB::transaction(function () use ($request, $id, $data) {
            $row = DB::table('order_requests')->lockForUpdate()->find($id);
            abort_unless($row, 404);
            if ($row->status === $data['to']) {
                return; // Повтор.
            }
            if ($row->status !== $data['from']) {
                Orders::reject('status', 'Заявка уже изменена, обновите страницу');
            }
            DB::table('order_requests')->where('id', $id)->update([
                'status' => $data['to'], 'handled_by' => $request->user()->id, 'handled_at' => now(),
            ]);
        });
        // С доски заявку переводят, не открывая карточку.
        return redirect($request->boolean('board') ? '/atelier/orders' : '/atelier/requests/'.$id);
    }

    /** Заметки о разговоре и комментарий мастеру: при создании заказа переходят в него. */
    public function notes(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        abort_unless(DB::table('order_requests')->where('id', $id)->exists(), 404);
        DB::table('order_requests')->where('id', $id)->update(
            // Пустая строка — комментарий стёрли: пожелания клиента в него больше не подставляем.
            array_map(strval(...), OrderController::noteFields($request)));
        return redirect('/atelier/requests/'.$id);
    }
}
