<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Кабинет клиентки: вход по коду из письма, свои заявки, заказы, оплаты и встречи.
 * Клиентка видит только заявки и заказы со своей почтой. Внутренние заметки, история стадий, авторы
 * и итоги примерок ей не передаются.
 */
class ClientController
{
    /** Почта вошедшей клиентки в сессии. */
    public const SESSION = 'client_email';
    /** Заказ, который открывали до входа, и заказ, который сейчас оплачивают. */
    public const NEXT = 'client_next';
    public const PAYING = 'client_paying';
    private const PENDING = 'client_pending';
    private const PENDING_AT = 'client_pending_at';
    /** Запросов кода в час: на одну почту и с одного адреса. */
    private const PER_EMAIL = 5;
    private const PER_IP = 20;
    /** Попыток ввода кода в 10 минут с одного адреса, сверх пяти попыток на каждый код. */
    private const VERIFY_PER_IP = 30;

    /** Публичный статус заказа: стадия словами для клиентки. */
    public const PUBLIC = [
        'prepay' => 'Ждём предоплату',
        'waiting' => 'Ждём вещь в ателье',
        'work' => 'В работе',
        'fitting' => 'Ожидается примерка',
        'ready' => 'Готово к выдаче',
        'payment' => 'Ждём оплату',
        'paid' => 'Оплачено, можно забрать',
        'packing' => 'Оплачено, готовим к отправке',
        'issued' => 'Выдано',
        'sent' => 'Передано в доставку',
        'delivered' => 'Доставлено',
        'cancelled' => 'Отменён',
    ];

    /** Действия клиентки со встречей. */
    private const ACTIONS = ['confirm', 'request'];

    public function login(Request $request)
    {
        if ($request->session()->has(self::SESSION)) {
            return redirect('/atelier/kabinet');
        }
        $at = $request->session()->get(self::PENDING_AT);

        return Inertia::render('ClientLogin', [
            'pending' => $request->session()->get(self::PENDING),
            'wait' => $at ? max(0, ClientCodes::RESEND_SECONDS - (time() - $at)) : 0,
            'minutes' => ClientCodes::MINUTES,
            'stand' => app()->environment('staging'),
        ]);
    }

    /**
     * Запрос кода. Ответ одинаковый для любой почты: письмо уходит, только если почта есть в заказе или заявке.
     * Письмо отправляется после ответа, чтобы время ответа не выдавало, есть ли они.
     */
    public function code(Request $request)
    {
        $email = ClientCodes::normalize((string) $request->validate(['email' => 'required|email|max:255'])['email']);
        $keys = ['atelier-client-code:'.$email => self::PER_EMAIL, 'atelier-client-code-ip:'.$request->ip() => self::PER_IP];
        foreach ($keys as $key => $max) {
            if (RateLimiter::tooManyAttempts($key, $max)) {
                return back()->withErrors(['email' => 'Слишком много запросов кода. Попробуйте через час']);
            }
        }
        foreach (array_keys($keys) as $key) {
            RateLimiter::hit($key, 3600);
        }

        $request->session()->put([self::PENDING => $email, self::PENDING_AT => time()]);
        if (ClientCodes::known($email) && ($code = ClientCodes::issue($email))) {
            dispatch(fn () => ClientCodes::send($email, $code))->afterResponse();
        }
        return redirect('/atelier/kabinet/vhod');
    }

    public function verify(Request $request)
    {
        $code = (string) $request->validate(['code' => 'required|string|max:20'])['code'];
        $email = $request->session()->get(self::PENDING);
        if (!$email) {
            return redirect('/atelier/kabinet/vhod');
        }
        $key = 'atelier-client-verify:'.$request->ip();
        if (RateLimiter::tooManyAttempts($key, self::VERIFY_PER_IP)) {
            return back()->withErrors(['code' => 'Слишком много попыток. Попробуйте через 10 минут']);
        }
        RateLimiter::hit($key, 600);
        if (!ClientCodes::verify($email, preg_replace('/\D+/', '', $code))) {
            return back()->withErrors(['code' => 'Неверный или устаревший код. Проверьте письмо или запросите новый код']);
        }

        // Новая сессия после входа: прежний идентификатор не переживает вход.
        $request->session()->forget([self::PENDING, self::PENDING_AT]);
        $request->session()->regenerate();
        $request->session()->regenerateToken();
        $request->session()->put(self::SESSION, $email);
        $next = $request->session()->pull(self::NEXT);
        return redirect('/atelier/kabinet'.($next && self::own($email, $next) ? '/orders/'.$next : ''));
    }

    /** Выход клиентки. Сессию сотрудника в том же браузере не трогает. */
    public function logout(Request $request)
    {
        $request->session()->forget([self::SESSION, self::PENDING, self::PENDING_AT, self::NEXT, self::PAYING]);
        $request->session()->regenerate(true);
        $request->session()->regenerateToken();
        Inertia::clearHistory();
        return redirect('/atelier/kabinet/vhod');
    }

    /** Публичный статус: выдача, затем отмена, ожидание вещи в ремонт, иначе стадия. «Оплачено» — только в последней. */
    public static function status(object $order, ?int $paid = null): string
    {
        return match (true) {
            $order->handover_state !== null => $order->handover_state,
            $order->cancelled_at !== null => 'cancelled',
            $order->stage === 'work' && $order->inbound_state === 'waiting' => 'waiting',
            $order->stage === 'payment' && Billing::settled($order, $paid) => $order->handover_method === 'delivery' ? 'packing' : 'paid',
            default => $order->stage,
        };
    }

    private static function own(string $email, int $id): bool
    {
        return DB::table('orders')->where('id', $id)->where('email', $email)->exists();
    }

    public function index(Request $request)
    {
        $email = $request->session()->get(self::SESSION);
        // Возврат со страницы оплаты: сразу к оплачиваемому заказу.
        $paying = $request->has('oplata') ? $request->session()->get(self::PAYING) : null;
        $order = PayLinkController::find($request->query('oplata'));
        if ($order && $order->id !== $paying) {
            return redirect(PayLinkController::path($order->pay_token).'?itog=1'); // Платили не из этого кабинета.
        }
        if ($paying && self::own($email, $paying)) {
            return redirect('/atelier/kabinet/orders/'.$paying.'?oplata=1');
        }
        return Inertia::render('Cabinet', [
            'orders' => self::orders($email), 'requests' => self::talking($email)->concat(self::requests($email)), ...self::common($email),
        ]);
    }

    /** Один заказ по своему адресу. Чужой — 404. */
    public function show(Request $request, int $id)
    {
        $email = $request->session()->get(self::SESSION);
        $order = self::orders($email, $id)[0] ?? null;
        if (!$order) {
            abort_unless(self::own($email, $id), 404);
            return redirect('/atelier/kabinet'); // Заказ снова согласовывают: он показан в списке.
        }
        return Inertia::render('CabinetOrder', ['order' => $order, ...self::common($email)]);
    }

    /** Фото изделия — первый снимок из заявки, по которой создан свой заказ. */
    public function photo(Request $request, int $id): StreamedResponse
    {
        $email = $request->session()->get(self::SESSION);
        abort_unless(self::own($email, $id), 404);
        return Files::send(self::photos($email, [$id])->get($id) ?? abort(404));
    }

    /**
     * Только из заявок с той же почтой: если заказ передали на другую, прежние вложения не показываем.
     *
     * @return Collection<int, object> первый снимок заявки по номеру заказа
     */
    private static function photos(string $email, iterable $ids): Collection
    {
        return DB::table('order_request_files')
            ->join('order_requests', 'order_requests.id', '=', 'order_request_files.request_id')
            ->whereIn('order_requests.order_id', $ids)->where('order_requests.email', $email)
            ->where('order_request_files.mime', 'like', 'image/%')
            ->orderByDesc('order_request_files.id')->get(['order_request_files.*', 'order_requests.order_id'])->keyBy('order_id');
    }

    private static function common(string $email): array
    {
        return [
            'email' => $email, 'services' => Workflow::SERVICES, 'statuses' => self::PUBLIC,
            'meetingStatuses' => Fittings::STATUSES, 'methods' => Handover::METHODS,
            'online' => Yookassa::enabled(), 'stand' => app()->environment('staging'),
        ];
    }

    /** Заказ, который вернули в согласование, клиент видит в списке так же, как заявку. Отменённый — снова как заказ. */
    private static function talking(string $email): Collection
    {
        return DB::table('orders')->where('email', $email)->where('stage', Talk::STAGE)->whereNull('cancelled_at')
            ->orderByDesc('id')->get(['id', 'garment', 'service'])
            ->map(fn ($o) => ['id' => $o->id, 'garment' => $o->garment, 'service' => $o->service, 'closed' => false, 'talk' => true, 'sent' => null]);
    }

    /**
     * Свои заявки без заказа, новые первыми. Почту в форме никто не подтверждает, заявку мог оставить посторонний,
     * поэтому имени, телефона, пожеланий и файлов здесь нет.
     */
    private static function requests(string $email): Collection
    {
        return RequestController::forClient($email)->orderByDesc('id')
            ->get(['id', 'garment', 'service', 'status', 'created_at'])
            ->map(fn ($r) => [
                'id' => $r->id, 'garment' => $r->garment, 'service' => $r->service, 'closed' => $r->status === 'closed', 'talk' => $r->status === 'talk',
                // День отправки — по Москве: в БД время UTC, ночная заявка иначе получила бы вчерашнюю дату.
                'sent' => Carbon::parse($r->created_at, 'UTC')->setTimezone('Europe/Moscow')->toDateString(),
            ]);
    }

    /** Свои заказы, новые первыми, или один из них. */
    private static function orders(string $email, ?int $id = null): Collection
    {
        $orders = DB::table('orders')->where('email', $email)
            ->where(fn ($q) => $q->where('stage', '!=', Talk::STAGE)->orWhereNotNull('cancelled_at'))
            ->when($id, fn ($q) => $q->where('id', $id))->orderByDesc('id')
            ->get(['id', 'garment', 'service', 'stage', 'due', 'price', 'deposit', 'delivery_price',
                'handover_method', 'handover_state', 'inbound_state', 'cancelled_at', 'created_at']);
        $ids = $orders->pluck('id');
        $payments = DB::table('payments')->whereIn('order_id', $ids)->orderBy('created_at')
            ->get(['order_id', 'amount', 'created_at'])->groupBy('order_id');
        $meetings = DB::table('order_meetings')->whereIn('order_id', $ids)->orderBy('id')
            ->get(['id', 'order_id', 'status', 'starts_at'])->groupBy('order_id');
        // Своё пожелание при переносе клиентка видит, пока перенос не обработан.
        $wishes = DB::table('order_meeting_changes')->whereIn('meeting_id', $meetings->flatten()->pluck('id'))
            ->where('to_status', 'reschedule')->orderBy('id')->get(['meeting_id', 'note'])->keyBy('meeting_id');

        $photos = self::photos($email, $ids);
        $calc = Billing::load($orders);
        return $orders->map(function ($order) use ($payments, $meetings, $wishes, $photos, $calc) {
            $frozen = Orders::closed($order);
            $paid = $payments->get($order->id, collect());
            $number = 0;
            return [
                'id' => $order->id, 'garment' => $order->garment, 'service' => $order->service,
                'status' => self::status($order, (int) $paid->sum('amount')), 'due' => $order->due,
                'handover_method' => $order->handover_method,
                'photo' => $photos->has($order->id) ? '/atelier/kabinet/orders/'.$order->id.'/photo' : null,
                'price' => $order->price, 'deposit' => $order->deposit,
                'paid' => $paid->sum('amount'), 'balance' => Billing::balance($order, (int) $paid->sum('amount')),
                ...Billing::clientView($order, $calc($order->id)),
                'payments' => $paid->map(fn ($p) => ['amount' => $p->amount, 'created_at' => $p->created_at])->values(),
                'meetings' => $meetings->get($order->id, collect())->map(function ($m) use (&$number, $frozen, $wishes) {
                    return [
                        'id' => $m->id, 'status' => $m->status, 'starts_at' => $m->starts_at,
                        'n' => $m->status === 'noshow' ? null : ++$number,
                        'wish' => $m->status === 'reschedule' ? $wishes->get($m->id)?->note : null,
                        'actions' => $frozen ? [] : array_values(array_intersect(self::ACTIONS,
                            Fittings::actions($m->status))),
                    ];
                })->values(),
            ];
        })->values();
    }

    /** Клиентка подтверждает встречу или просит перенос. Чужой заказ — 404. */
    public function meeting(Request $request, int $id, int $meeting)
    {
        $data = $request->validate([
            'action' => ['required', 'string', Rule::in(self::ACTIONS)],
            'from' => ['required', 'string', Rule::in(array_keys(Fittings::STATUSES))],
            'note' => ['exclude_unless:action,request', 'required', 'string', 'max:500'],
        ]);
        abort_unless(self::own($request->session()->get(self::SESSION), $id), 404);
        MeetingController::change($id, $meeting, $data['action'], $data['from'], null, $data['note'] ?? null, null);
        return redirect('/atelier/kabinet/orders/'.$id);
    }
}
