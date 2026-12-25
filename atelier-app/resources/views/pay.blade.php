{{-- Оплата по ссылке из письма, см. PayLinkController. Личных данных здесь быть не должно. --}}
@extends('service')
@section('title', ['open' => 'Оплата заказа', 'paid' => 'Оплачено'][$state] ?? 'Платить не нужно')
@section('head')
    <meta name="robots" content="noindex, nofollow">
@endsection
@section('main')
    <main class="auth pay">
        <p class="code">Заказ № {{ $number }}</p>
        <h1>@yield('title')</h1>
        @if ($state === 'paid')
            <p class="sub">Спасибо, оплата получена.</p>
        @elseif ($state === 'cancelled')
            <p class="sub">Заказ отменён.</p>
        @elseif ($state === 'none')
            <p class="sub">Этот счёт больше не действует. Если появится новый, пришлём письмо.</p>
        @endif
        <dl>
            <dt>Изделие</dt><dd>{{ $garment }}</dd>
            @if ($invoice)
                <dt>Счёт</dt><dd>{{ App\Billing::KINDS[$invoice->kind] }}@if ($invoice->delivery && $invoice->kind !== 'delivery')<small>Вместе с доставкой {{ App\Terms::money($invoice->delivery) }}</small>@endif</dd>
                <dt>Сумма</dt><dd class="sum">{{ App\Terms::money($invoice->amount) }}</dd>
            @endif
        </dl>
        @if ($state === 'open' && $online)
            @if ($error)
                <p class="err" role="alert">{{ $error }}</p>
            @endif
            @if ($started)
                <p id="wait" class="note" role="status">{{ $checking ? 'Проверяем оплату, это займёт несколько секунд…' : 'Оплата уже начата. Если вы заплатили, итог скоро появится здесь.' }}</p>
            @endif
            <form method="post" action="{{ $path }}">
                <input type="hidden" name="invoice" value="{{ $invoice->id }}">
                @if ($terms)
                    <h2>Условия заказа</h2>
                    <p class="terms-text" tabindex="0" role="region" aria-label="Условия заказа">{{ $terms }}</p>
                    <label class="check"><input name="terms" value="1" type="checkbox" required><span>Согласен(на) с условиями</span></label>
                @endif
                <div><button class="btn">{{ $started ? 'Продолжить оплату' : 'Оплатить' }} {{ App\Terms::money($invoice->amount) }}</button></div>
            </form>
        @elseif ($state === 'open')
            <p class="note">Онлайн-оплата пока недоступна. Позвоните в ателье.</p>
        @endif
        <p class="after">Вопросы по заказу: <a href="tel:{{ preg_replace('/[^+\d]/', '', App\NoticeTexts::PHONE) }}">{{ App\NoticeTexts::PHONE }}</a></p>
    </main>
    @if ($checking)
        <script>
            // Вернулись из ЮKassa: до 10 раз, раз в 3 секунды, узнаём итог.
            (async () => {
                for (let i = 0; i < 10; i++) {
                    try {
                        const answer = await fetch(@json($path.'/itog'), { method: 'POST' })
                        if (answer.ok && !(await answer.json()).wait) return location.replace(@json($path))
                    } catch {}
                    await new Promise(next => setTimeout(next, 3000))
                }
                document.getElementById('wait').textContent = 'Оплата ещё не подтверждена. Если вы заплатили, обновите страницу через пару минут.'
            })()
        </script>
    @endif
@endsection
