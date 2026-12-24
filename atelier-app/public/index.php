<?php

// This demo deliberately has no public web-server entry point.
if (PHP_SAPI !== 'cli-server' || $_SERVER['REMOTE_ADDR'] !== '127.0.0.1'
    || !preg_match('/^127\.0\.0\.1:\d+$/D', $_SERVER['HTTP_HOST'] ?? '')) {
    http_response_code(403);
    exit;
}

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (preg_match('~^/atelier/build/assets/[\w.-]+\.(js|css|woff2|jpg|png)$~D', $path) && is_file(__DIR__.$path)) {
    return false;
}

$_SERVER['SCRIPT_NAME'] = '/index.php';
header('Cache-Control: private, no-store');
require __DIR__.'/../vendor/autoload.php';
$app = require __DIR__.'/../bootstrap/app.php';
$app->handleRequest(Illuminate\Http\Request::capture());
