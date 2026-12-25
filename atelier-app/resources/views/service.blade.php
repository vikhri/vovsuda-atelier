{{-- Страница без Vue, сессии и базы: ошибка или переход. --}}
@php
    $staff = request()->is('atelier/orders*', 'atelier/requests*', 'atelier/staff*', 'atelier/notices*', 'atelier/login', 'atelier/invite*');
    $cabinet = request()->is('atelier/kabinet*', 'atelier/oplata*');
    [$url, $label] = $staff ? ['/atelier/orders', 'К заказам'] : ($cabinet ? ['/atelier/kabinet', 'К моим заказам'] : ['/atelier/', 'На главную ателье']);
@endphp
<!doctype html>
<html lang="ru">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="no-referrer">
    <title>@yield('title') — ателье VOVSUDA</title>
    @yield('head')
    @vite('resources/service.css', 'atelier/build')
</head>
<body>
<div class="at service {{ $staff ? 'staff' : 'client' }}">
    @if ($staff)
        <header class="adm-top on-taupe">
            <a class="logo" href="/atelier/orders" aria-label="VOVSUDA — рабочее место ателье"><img src="{{ Vite::asset('resources/img/logo-white.png', 'atelier/build') }}" alt="" width="1052" height="124"></a>
            <span class="sect">Ателье</span>
            <a class="to-site" href="https://vovsuda.com/">vovsuda.com</a>
        </header>
    @else
        <header class="site-head">
            <a class="logo" href="/atelier/" aria-label="VOVSUDA — Ателье"><img src="{{ Vite::asset('resources/img/logo.png', 'atelier/build') }}" alt="" width="1300" height="263"></a>
            <nav aria-label="Ателье">
                <a href="/atelier/">Ателье</a>
                <a href="/atelier/kabinet">Мои заказы</a>
                <a class="to-site" href="https://vovsuda.com/">vovsuda.com</a>
            </nav>
        </header>
    @endif
    @section('main')
    <main class="auth">
        <p class="code">@yield('code')</p>
        <h1>@yield('title')</h1>
        <p class="sub">@yield('text')</p>
        <a class="btn" href="@yield('url', $url)">@yield('label', $label)</a>
    </main>
    @show
</div>
</body>
</html>
