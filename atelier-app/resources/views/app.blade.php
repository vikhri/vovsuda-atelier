<!doctype html>
<html lang="ru">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="atelier-xsrf" content="{{ App\Csrf::cookieName() }}">
    <title>Ателье VOVSUDA</title>
    @vite('resources/app.ts', 'atelier/build')
    @inertiaHead
</head>
<body>@inertia</body>
</html>
