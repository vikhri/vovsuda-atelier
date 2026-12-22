<?php

// Front controller закрытого стенда. Веб-сервер передаёт сюда запросы /atelier/ через заглушку
// в веб-корне, код приложения лежит вне веб-корня. Локальный запуск идёт через index.php.
if (PHP_SAPI === 'cli' || PHP_SAPI === 'cli-server'
    || !preg_match('~^/atelier(/|$)~', $_SERVER['REQUEST_URI'] ?? '')) {
    http_response_code(404);
    exit;
}

// Laravel видит приложение в корне, а префикс /atelier остаётся частью маршрутов.
$_SERVER['SCRIPT_NAME'] = $_SERVER['PHP_SELF'] = '/index.php';
header('Cache-Control: private, no-store');
require __DIR__.'/../vendor/autoload.php';
$app = require __DIR__.'/../bootstrap/app.php';
$app->handleRequest(Illuminate\Http\Request::capture());
