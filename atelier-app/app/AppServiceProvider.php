<?php

namespace App;

use Illuminate\Support\ServiceProvider;
use Illuminate\Support\Facades\Http;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        if (!$this->app->environment('local', 'testing')) {
            throw new \RuntimeException('Only local and testing environments are supported.');
        }

        // No inherited database URL, external session store or mail transport.
        config([
            'app.debug' => false,
            'filesystems.disks.local.serve' => false,
            'app.url' => 'http://127.0.0.1:8123',
            'database.default' => 'atelier',
            'database.connections' => ['atelier' => [
                'driver' => 'sqlite',
                'database' => database_path($this->app->environment('testing') ? 'test.sqlite' : 'demo.sqlite'),
                'foreign_key_constraints' => true,
                'transaction_mode' => 'IMMEDIATE',
                'busy_timeout' => 5000,
            ]],
            'session.driver' => 'file',
            'session.cookie' => 'vovsuda_atelier_'.$this->app->environment(),
            'session.files' => storage_path('framework/sessions/'.$this->app->environment()),
            'session.path' => '/atelier',
            'session.domain' => null,
            'session.secure' => false,
            'session.same_site' => 'strict',
            'cache.default' => 'file',
            'queue.default' => 'sync',
            'mail.default' => 'array',
            'logging.default' => 'single',
            'auth.providers.users.model' => Employee::class,
            'inertia.history.encrypt' => true,
        ]);
    }

    public function boot(): void
    {
        Http::preventStrayRequests();
    }
}
