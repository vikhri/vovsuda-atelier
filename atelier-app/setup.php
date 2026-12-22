<?php

if (PHP_SAPI !== 'cli') {
    exit(1);
}
chdir(__DIR__);
if (file_exists('.env') && !preg_match('/^APP_ENV=(local|testing)\r?$/m', file_get_contents('.env'))) {
    fwrite(STDERR, "setup.php is for local and testing only; use deploy/ on the stand.\n");
    exit(1);
}
foreach (['bootstrap/cache', 'storage/framework/views', 'storage/framework/sessions/local', 'storage/framework/sessions/testing',
    'storage/framework/cache/data', 'storage/logs'] as $dir) {
    if (!is_dir($dir) && !mkdir($dir, 0700, true)) {
        exit(1);
    }
}
if (!file_exists('.env')) {
    file_put_contents('.env', "APP_ENV=local\nAPP_KEY=base64:".base64_encode(random_bytes(32))."\n");
}
foreach (['demo', 'test'] as $db) {
    if (!file_exists("database/$db.sqlite")) {
        touch("database/$db.sqlite");
    }
}
require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
exit($app->handleCommand(new Symfony\Component\Console\Input\ArrayInput([
    'command' => 'migrate', '--seed' => true,
])));
